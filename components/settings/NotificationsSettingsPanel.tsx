"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  NATIVE_NOTIFICATION_CHANNELS,
  NATIVE_NOTIFICATION_HISTORY_STORAGE_KEY,
  NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT,
  NATIVE_NOTIFICATION_SETTINGS_STORAGE_KEY,
  initializeNativeNotificationPolicy,
  type NativeNotificationChannel,
  type NativeNotificationHistoryItem,
  type NativeNotificationPolicy,
} from "@/lib/native-notifications";
import { ConfigButton, ConfigSwitch } from "../SettingsUi";

const SOURCE_LABELS: Record<string, string> = {
  native: "系统扩展",
  toast: "网页操作",
  "attention-inpage": "站内提醒",
  "attention-sound": "提示音",
  "attention-desktop": "桌面通知",
};

const TYPE_LABELS: Record<string, string> = {
  info: "信息",
  success: "成功",
  warning: "警告",
  error: "错误",
};

const CHANNEL_NAME_MAP = new Map<string, string>(
  NATIVE_NOTIFICATION_CHANNELS.map((channel) => [channel.id, channel.name]),
);

function getDesktopDiagnostic(): { label: string; tone: "ok" | "warn" | "muted"; canRequest: boolean } {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return { label: "当前环境不支持", tone: "muted", canRequest: false };
  }
  if (!window.isSecureContext) {
    return { label: "HTTP 非安全上下文受限", tone: "warn", canRequest: false };
  }
  if (Notification.permission === "granted") {
    return { label: "已授权可用", tone: "ok", canRequest: false };
  }
  if (Notification.permission === "denied") {
    return { label: "已被浏览器拒绝", tone: "warn", canRequest: false };
  }
  return { label: "等待授权", tone: "muted", canRequest: true };
}

function formatNotificationTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString([], {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export function NotificationsSettingsPanel() {
  const [policy, setPolicy] = useState<NativeNotificationPolicy | null>(() => initializeNativeNotificationPolicy());
  const [settings, setSettings] = useState<Record<string, boolean>>(() => policy?.getSettings() ?? {});
  const [history, setHistory] = useState<NativeNotificationHistoryItem[]>(() => (policy?.history() ?? []).slice(0, 60));
  const [desktopDiag, setDesktopDiag] = useState(() => getDesktopDiagnostic());

  const refresh = useCallback(() => {
    const currentPolicy = initializeNativeNotificationPolicy();
    setPolicy(currentPolicy);
    if (currentPolicy) {
      setSettings(currentPolicy.getSettings());
      setHistory(currentPolicy.history().slice(0, 60));
    }
    setDesktopDiag(getDesktopDiagnostic());
  }, []);

  useEffect(() => {
    refresh();
    const onChange = () => refresh();
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === NATIVE_NOTIFICATION_SETTINGS_STORAGE_KEY ||
        event.key === NATIVE_NOTIFICATION_HISTORY_STORAGE_KEY
      ) {
        refresh();
      }
    };
    window.addEventListener(NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(NATIVE_NOTIFICATION_POLICY_CHANGE_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh]);

  const channels = useMemo<readonly NativeNotificationChannel[]>(
    () => policy?.channels ?? NATIVE_NOTIFICATION_CHANNELS,
    [policy],
  );

  const groupedChannels = useMemo(() => {
    const groups = new Map<string, NativeNotificationChannel[]>();
    for (const ch of channels) {
      const list = groups.get(ch.group) ?? [];
      list.push(ch);
      groups.set(ch.group, list);
    }
    return Array.from(groups.entries());
  }, [channels]);

  const enabledCount = useMemo(
    () => channels.filter((ch) => settings[ch.id] !== false).length,
    [channels, settings],
  );

  const setChannelEnabled = (id: string, enabled: boolean) => {
    policy?.setEnabled(id, enabled);
    refresh();
  };

  const handleEnableAll = () => {
    for (const ch of channels) policy?.setEnabled(ch.id, true);
    refresh();
  };

  const handleDisableAll = () => {
    for (const ch of channels) policy?.setEnabled(ch.id, false);
    refresh();
  };

  const handleReset = () => {
    policy?.reset();
    refresh();
  };

  const handleClearHistory = () => {
    policy?.clearHistory();
    refresh();
  };

  const handleRequestDesktopPermission = async () => {
    if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") return;
    try {
      await Notification.requestPermission();
    } finally {
      setDesktopDiag(getDesktopDiagnostic());
    }
  };

  return (
    <section className="settings-general settings-notifications-page" aria-label="通知管理">
      <div className="settings-notifications-header">
        <div className="settings-notifications-title-block">
          <div className="settings-notifications-title-row">
            <h2 className="settings-general-title">通知管理</h2>
            <span className="settings-pill-badge">
              {enabledCount} / {channels.length} 类已开启
            </span>
          </div>
          <p className="settings-row-description">
            按来源和级别控制通知是否显示、响铃或发送到桌面；设置即时生效并保存在当前浏览器。
          </p>
        </div>

        <div className="settings-notifications-actions" role="group" aria-label="通知批量操作">
          <ConfigButton size="small" variant="secondary" onClick={handleEnableAll}>
            全部开启
          </ConfigButton>
          <ConfigButton size="small" variant="secondary" onClick={handleDisableAll}>
            全部静音
          </ConfigButton>
          <ConfigButton size="small" variant="ghost" onClick={handleReset}>
            恢复默认
          </ConfigButton>
        </div>
      </div>

      {groupedChannels.map(([groupName, items]) => (
        <section key={groupName} className="settings-card settings-notifications-group" aria-label={groupName}>
          <div className="settings-card-header">
            <h3 className="settings-card-title">{groupName}</h3>
          </div>
          <div className="settings-card-body">
            {items.map((item) => {
              const enabled = settings[item.id] !== false;
              const isDesktop = item.id === "attention-desktop";
              return (
                <div key={item.id} className="settings-row is-switch-row" data-notification-row={item.id}>
                  <div className="settings-row-info">
                    <div className="settings-notifications-item-head">
                      <span className="settings-row-label">{item.name}</span>
                      {isDesktop && (
                        <span className={`settings-notifications-diag is-${desktopDiag.tone}`}>
                          桌面能力：{desktopDiag.label}
                        </span>
                      )}
                      {isDesktop && desktopDiag.canRequest && (
                        <ConfigButton size="small" variant="secondary" onClick={() => void handleRequestDesktopPermission()}>
                          授权桌面通知
                        </ConfigButton>
                      )}
                    </div>
                    <div className="settings-row-description">{item.desc}</div>
                  </div>
                  <div className="settings-row-control">
                    <ConfigSwitch
                      checked={enabled}
                      label={item.name}
                      onChange={(next) => setChannelEnabled(item.id, next)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <section className="settings-card settings-notifications-history-card" aria-label="通知历史">
        <div className="settings-card-header settings-notifications-history-header">
          <div>
            <div className="settings-notifications-title-row">
              <h3 className="settings-card-title">通知历史</h3>
              <span className="settings-pill-badge">最近 {history.length} 条</span>
            </div>
            <p className="settings-row-description">被静音的通知仍会记录在这里，便于事后排查。</p>
          </div>
          <ConfigButton size="small" variant="secondary" disabled={history.length === 0} onClick={handleClearHistory}>
            清空历史
          </ConfigButton>
        </div>

        <div className="settings-notifications-history-list">
          {history.length === 0 ? (
            <div className="settings-notifications-history-empty">暂无通知历史</div>
          ) : (
            history.map((item) => {
              const sourceLabel = SOURCE_LABELS[item.channel] ?? "系统消息";
              const channelLabel = CHANNEL_NAME_MAP.get(item.settingId) ?? (item.settingId ? "扩展提醒" : "通用提醒");
              const typeLabel = TYPE_LABELS[item.type] ?? "提示";
              return (
                <article key={item.id} className="settings-notifications-history-item">
                  <div className="settings-notifications-history-meta">
                    <span className="settings-notifications-history-time">{formatNotificationTime(item.timestamp)}</span>
                    <span className={`settings-notifications-history-badge${item.suppressed ? " is-suppressed" : ""}`}>
                      {item.suppressed ? "已静音" : "已显示"} · {typeLabel}
                    </span>
                  </div>
                  <div className="settings-notifications-history-body">
                    <div className="settings-notifications-history-source">
                      {sourceLabel} · {channelLabel}
                    </div>
                    <div className="settings-notifications-history-message">{item.message}</div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>
    </section>
  );
}
