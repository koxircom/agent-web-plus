"use client";

import { useCallback, useEffect, useState } from "react";
import { ConfigButton } from "../SettingsUi";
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

const DEFAULT_RELEASE_URL = "https://github.com/earendil-works/pi/releases";

function readUpdateSnapshot(): {
  suiteVersion: string;
  agent: PiAgentUpdateState;
  canCheckUpdate: boolean;
} {
  if (typeof window === "undefined") {
    return {
      suiteVersion: "unknown",
      agent: {
        currentVersion: "unknown",
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: DEFAULT_RELEASE_URL,
        checkedAt: 0,
        isChecking: false,
        error: null,
      },
      canCheckUpdate: false,
    };
  }
  const w = window as unknown as {
    __PI_WEB_STANDALONE_VERSION__?: string;
    __PI_OFFICIAL_AGENT_VERSION__?: string;
    __PI_AGENT_UPDATE_STATE__?: Partial<PiAgentUpdateState>;
    __PI_ENH_CHECK_AGENT_UPDATE__?: (force?: boolean) => Promise<PiAgentUpdateState>;
  };
  const suiteVersion = String(w.__PI_WEB_STANDALONE_VERSION__ || "unknown").replace(/^v/, "");
  const st = w.__PI_AGENT_UPDATE_STATE__;
  const currentVersion = String(st?.currentVersion || w.__PI_OFFICIAL_AGENT_VERSION__ || "unknown").replace(/^v/, "");
  return {
    suiteVersion,
    agent: {
      currentVersion,
      latestVersion: st?.latestVersion ?? null,
      updateAvailable: Boolean(st?.updateAvailable),
      releaseUrl: st?.releaseUrl || DEFAULT_RELEASE_URL,
      checkedAt: st?.checkedAt ?? 0,
      isChecking: Boolean(st?.isChecking),
      error: st?.error ?? null,
    },
    canCheckUpdate: typeof w.__PI_ENH_CHECK_AGENT_UPDATE__ === "function",
  };
}

export function GeneralMaintenanceSection() {
  const [snapshot, setSnapshot] = useState(() => readUpdateSnapshot());
  const [checking, setChecking] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const syncSnapshot = useCallback(() => {
    setSnapshot(readUpdateSnapshot());
  }, []);

  useEffect(() => {
    syncSnapshot();
    const onStateChange = () => syncSnapshot();
    window.addEventListener("pi-agent-update-state-change", onStateChange);
    window.addEventListener("pi-enhancements-ready", onStateChange);
    const timer = window.setTimeout(syncSnapshot, 400);
    return () => {
      window.removeEventListener("pi-agent-update-state-change", onStateChange);
      window.removeEventListener("pi-enhancements-ready", onStateChange);
      window.clearTimeout(timer);
    };
  }, [syncSnapshot]);

  const handleForceReload = () => {
    const w = window as unknown as { __PI_ENH_FORCE_HARD_RELOAD__?: () => void };
    if (typeof w.__PI_ENH_FORCE_HARD_RELOAD__ === "function") {
      w.__PI_ENH_FORCE_HARD_RELOAD__();
    } else {
      window.location.reload();
    }
  };

  const handleRestartService = () => {
    const w = window as unknown as { __PI_ENH_MANUAL_RESTART_PI_WEB__?: () => void };
    if (typeof w.__PI_ENH_MANUAL_RESTART_PI_WEB__ === "function") {
      w.__PI_ENH_MANUAL_RESTART_PI_WEB__();
    } else {
      setStatusMessage("当前运行环境未提供重启服务入口。");
    }
  };

  const handleCheckUpdate = async () => {
    const w = window as unknown as {
      __PI_ENH_CHECK_AGENT_UPDATE__?: (force?: boolean) => Promise<PiAgentUpdateState>;
    };
    if (typeof w.__PI_ENH_CHECK_AGENT_UPDATE__ !== "function") {
      setStatusMessage("上游更新检查器尚未就绪。");
      return;
    }
    setChecking(true);
    setStatusMessage(null);
    try {
      const next = await w.__PI_ENH_CHECK_AGENT_UPDATE__(true);
      syncSnapshot();
      if (next?.updateAvailable && next.latestVersion) {
        setStatusMessage(`发现 Pi Agent 新版本 v${next.latestVersion}`);
      } else if (next?.latestVersion) {
        setStatusMessage(`Pi Agent 已是最新版本（v${next.latestVersion}）`);
      } else if (next?.error) {
        setStatusMessage(`检测失败：${next.error}`);
      }
    } finally {
      setChecking(false);
    }
  };

  const { suiteVersion, agent } = snapshot;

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
                title="手动重启 Pi Web 后台服务并在恢复后自动重新连接"
                onClick={handleRestartService}
              >
                重启 Pi Web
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
              <span className="settings-row-label">Web 前端发行版</span>
              <div className="settings-row-description">当前内置前端与独立增强包版本</div>
            </div>
            <div className="settings-row-control">
              <span className="settings-maintenance-version-val">
                {suiteVersion === "unknown" ? "读取中…" : `独立增强版 v${suiteVersion}`}
              </span>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">Pi Agent 本地核心</span>
              <div className="settings-row-description">本地安装的内核版本</div>
            </div>
            <div className="settings-row-control">
              <span className="settings-maintenance-version-val">
                {agent.currentVersion === "unknown" ? "读取中…" : `v${agent.currentVersion}`}
              </span>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">官方上游最新版本</span>
              <div className="settings-row-description">
                监控上游官方 Pi Coding Agent 发布动态，有新版本时在设置与新建页提示。
              </div>
              {statusMessage && (
                <p role="status" className="settings-maintenance-status">
                  {statusMessage}
                </p>
              )}
            </div>
            <div className="settings-row-control settings-maintenance-upstream">
              <span className="settings-maintenance-version-val">
                {agent.latestVersion ? `v${agent.latestVersion}` : "未检测"}
              </span>
              {agent.updateAvailable ? (
                <span className="settings-maintenance-badge is-update">可升级</span>
              ) : agent.latestVersion ? (
                <span className="settings-maintenance-badge is-latest">已是最新</span>
              ) : null}
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-label">更新操作</span>
            </div>
            <div className="settings-row-control settings-maintenance-actions">
              <a
                href={agent.releaseUrl || DEFAULT_RELEASE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="config-button config-button-small config-button-secondary settings-maintenance-link"
              >
                查看更新日志
              </a>
              <ConfigButton
                size="small"
                variant="secondary"
                disabled={checking || agent.isChecking}
                onClick={() => void handleCheckUpdate()}
              >
                {checking || agent.isChecking ? "正在检测…" : "立即检查更新"}
              </ConfigButton>
            </div>
          </div>
        </div>
      </SettingsGroup>
    </div>
  );
}
