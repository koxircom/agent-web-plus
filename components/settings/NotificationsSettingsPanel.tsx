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
import type {
  FeishuDeliveryMode,
  FeishuMessageFormat,
  FeishuNotificationEventsConfig,
  FeishuNotificationSummary,
  FeishuReceiveIdType,
} from "@/lib/api-types";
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
  const [feishuSummary, setFeishuSummary] = useState<FeishuNotificationSummary | null>(null);
  const [feishuEnabled, setFeishuEnabled] = useState(false);
  const [feishuDeliveryMode, setFeishuDeliveryMode] = useState<FeishuDeliveryMode>("webhook");
  const [feishuWebhookInput, setFeishuWebhookInput] = useState("");
  const [feishuSecretInput, setFeishuSecretInput] = useState("");
  const [feishuAppIdInput, setFeishuAppIdInput] = useState("");
  const [feishuAppSecretInput, setFeishuAppSecretInput] = useState("");
  const [feishuReceiveIdType, setFeishuReceiveIdType] = useState<FeishuReceiveIdType>("chat_id");
  const [feishuReceiveIdInput, setFeishuReceiveIdInput] = useState("");
  const [feishuCallbackTokenInput, setFeishuCallbackTokenInput] = useState("");
  const [feishuCallbackEncryptKeyInput, setFeishuCallbackEncryptKeyInput] = useState("");
  const [feishuMessageFormat, setFeishuMessageFormat] = useState<FeishuMessageFormat>("text");
  const [feishuBaseUrlInput, setFeishuBaseUrlInput] = useState("");
  const [feishuMinDurationSecInput, setFeishuMinDurationSecInput] = useState("10");
  const [feishuEvents, setFeishuEvents] = useState<FeishuNotificationEventsConfig>({
    durableCompleted: true,
    durableFailed: true,
    swarmCompleted: true,
    swarmFailed: true,
    swarmDecisionNeeded: true,
    codexAttention: true,
    askUserPending: true,
  });
  const [feishuBusy, setFeishuBusy] = useState<"idle" | "saving" | "testing">("idle");
  const [feishuStatusMessage, setFeishuStatusMessage] = useState("");
  const [feishuStatusError, setFeishuStatusError] = useState(false);

  const loadFeishuSummary = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications/feishu", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as FeishuNotificationSummary;
      setFeishuSummary(data);
      setFeishuEnabled(data.enabled);
      if (data.deliveryMode === "app" || data.deliveryMode === "webhook") {
        setFeishuDeliveryMode(data.deliveryMode);
      }
      if (data.receiveIdType) {
        setFeishuReceiveIdType(data.receiveIdType);
      }
      if (data.messageFormat === "interactive" || data.messageFormat === "text") {
        setFeishuMessageFormat(data.messageFormat);
      }
      setFeishuBaseUrlInput(data.baseUrl ?? "");
      if (typeof data.minDurationSeconds === "number" && Number.isFinite(data.minDurationSeconds)) {
        setFeishuMinDurationSecInput(String(data.minDurationSeconds));
      }
      if (data.events) {
        setFeishuEvents({ ...data.events, askUserPending: data.events.askUserPending !== false });
      }
    } catch {
      // Ignore offline/unauthenticated preview failures
    }
  }, []);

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
    void loadFeishuSummary();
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
  }, [loadFeishuSummary, refresh]);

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

  const buildFullFeishuPayload = (enabledOverride?: boolean): Record<string, unknown> => ({
    action: "save",
    enabled: enabledOverride ?? feishuEnabled,
    deliveryMode: feishuDeliveryMode,
    ...(feishuWebhookInput.trim() ? { webhookUrl: feishuWebhookInput.trim() } : {}),
    ...(feishuSecretInput.trim() ? { secret: feishuSecretInput.trim() } : {}),
    ...(feishuAppIdInput.trim() ? { appId: feishuAppIdInput.trim() } : {}),
    ...(feishuAppSecretInput.trim() ? { appSecret: feishuAppSecretInput.trim() } : {}),
    receiveIdType: feishuReceiveIdType,
    ...(feishuReceiveIdInput.trim() ? { receiveId: feishuReceiveIdInput.trim() } : {}),
    ...(feishuCallbackTokenInput.trim() ? { callbackVerificationToken: feishuCallbackTokenInput.trim() } : {}),
    ...(feishuCallbackEncryptKeyInput.trim() ? { callbackEncryptKey: feishuCallbackEncryptKeyInput.trim() } : {}),
    messageFormat: feishuMessageFormat,
    baseUrl: feishuBaseUrlInput.trim(),
    minDurationSeconds: Math.max(0, Math.min(3600, Math.round(Number(feishuMinDurationSecInput) || 0))),
    events: feishuEvents,
  });

  const submitFeishuSave = async (
    payload: Record<string, unknown>,
    options: { successMessage: string; clearInputs?: boolean; onRollback?: () => void },
  ) => {
    if (feishuBusy !== "idle") return;
    setFeishuBusy("saving");
    setFeishuStatusMessage("");
    setFeishuStatusError(false);
    try {
      const res = await fetch("/api/notifications/feishu", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { ok?: boolean; summary?: FeishuNotificationSummary; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || "保存失败");
      if (data.summary) {
        setFeishuSummary(data.summary);
        if (typeof data.summary.minDurationSeconds === "number" && Number.isFinite(data.summary.minDurationSeconds)) {
          setFeishuMinDurationSecInput(String(data.summary.minDurationSeconds));
        }
      }
      if (options.clearInputs) {
        setFeishuWebhookInput("");
        setFeishuSecretInput("");
        setFeishuAppIdInput("");
        setFeishuAppSecretInput("");
        setFeishuReceiveIdInput("");
        setFeishuCallbackTokenInput("");
        setFeishuCallbackEncryptKeyInput("");
      }
      setFeishuStatusMessage(options.successMessage);
    } catch (err) {
      options.onRollback?.();
      setFeishuStatusError(true);
      setFeishuStatusMessage(err instanceof Error ? err.message : "保存飞书配置失败");
    } finally {
      setFeishuBusy("idle");
    }
  };

  const handleFeishuToggle = (next: boolean) => {
    if (feishuBusy !== "idle") return;
    const prev = feishuEnabled;
    setFeishuEnabled(next);
    if (!next || feishuSummary?.configured) {
      void submitFeishuSave(
        { action: "save", enabled: next },
        {
          onRollback: () => setFeishuEnabled(prev),
          successMessage: next ? "飞书通知已启用（已自动保存）" : "飞书通知已停用（已自动保存）",
        },
      );
      return;
    }
    const hasPendingCredentials = feishuDeliveryMode === "app"
      ? Boolean(feishuAppIdInput.trim() && feishuAppSecretInput.trim() && feishuReceiveIdInput.trim())
      : Boolean(feishuWebhookInput.trim());
    if (hasPendingCredentials) {
      void submitFeishuSave(buildFullFeishuPayload(true), {
        clearInputs: true,
        onRollback: () => setFeishuEnabled(prev),
        successMessage: "飞书通知已启用（已自动保存）",
      });
      return;
    }
    setFeishuStatusError(false);
    setFeishuStatusMessage("请先填写下方配置后点击「保存飞书配置」");
  };

  const handleFeishuEventToggle = (key: keyof FeishuNotificationEventsConfig, checked: boolean) => {
    if (feishuBusy !== "idle") return;
    const prevEvents = feishuEvents;
    const nextEvents: FeishuNotificationEventsConfig = { ...feishuEvents, [key]: checked };
    setFeishuEvents(nextEvents);
    void submitFeishuSave(
      { action: "save", events: nextEvents },
      {
        onRollback: () => setFeishuEvents(prevEvents),
        successMessage: "飞书事件订阅已自动保存",
      },
    );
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

      <section className="settings-card" data-pi-feishu-settings="true" aria-label="飞书 Webhook 通知">
        <div className="settings-card-header settings-notifications-history-header">
          <div>
            <div className="settings-notifications-title-row">
              <h3 className="settings-card-title">飞书 Webhook 通知</h3>
              <span className="settings-pill-badge">
                {feishuSummary?.configured
                  ? `${feishuEnabled ? "已启用" : "已停用"} · ${
                      feishuSummary.deliveryMode === "app"
                        ? (feishuSummary.appIdMasked ?? "自建应用")
                        : (feishuSummary.webhookMasked ?? "Webhook")
                    }`
                  : "未配置"}
              </span>
            </div>
            <p className="settings-row-description">
              支持自定义机器人 Webhook 与飞书自建应用双通道（服务端只存脱敏摘要），覆盖 Durable 长任务、Swarm 团队协同、Codex 与 Pi ask_user 待确认事件。
            </p>
          </div>
          <ConfigSwitch
            checked={feishuEnabled}
            loading={feishuBusy === "saving"}
            disabled={feishuBusy !== "idle"}
            label="启用飞书通知"
            onChange={handleFeishuToggle}
          />
        </div>
        <div className="settings-card-body" style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ display: "grid", gap: 6 }}>
              <label style={{ fontSize: 12, color: "var(--text-muted)" }}>投递通道</label>
              <select
                data-pi-feishu-delivery-mode="true"
                value={feishuDeliveryMode}
                onChange={(e) => setFeishuDeliveryMode(e.target.value === "app" ? "app" : "webhook")}
                style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
              >
                <option value="webhook">自定义机器人 Webhook（通知 + 链接跳转）</option>
                <option value="app">飞书自建应用（支持卡片按钮一键回调）</option>
              </select>
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              <label style={{ fontSize: 12, color: "var(--text-muted)" }}>通知消息格式</label>
              <select
                data-pi-feishu-format="true"
                value={feishuMessageFormat}
                onChange={(e) => setFeishuMessageFormat(e.target.value === "interactive" ? "interactive" : "text")}
                style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
              >
                <option value="text">纯文本消息（仅提醒）</option>
                <option value="interactive">交互式卡片（支持按钮直接拍板/授权）</option>
              </select>
            </div>
          </div>

          {feishuDeliveryMode === "webhook" ? (
            <>
              <div style={{ display: "grid", gap: 6 }}>
                <label style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  Webhook URL {feishuSummary?.webhookMasked ? `（当前：${feishuSummary.webhookMasked}，留空保持不变）` : ""}
                </label>
                <input
                  type="url"
                  value={feishuWebhookInput}
                  onChange={(e) => setFeishuWebhookInput(e.target.value)}
                  placeholder={feishuSummary?.webhookMasked || "https://open.feishu.cn/open-apis/bot/v2/hook/..."}
                  style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    签名密钥 {feishuSummary?.hasSecret ? "（已保存，留空保持不变）" : "（可选）"}
                  </label>
                  <input
                    type="password"
                    value={feishuSecretInput}
                    onChange={(e) => setFeishuSecretInput(e.target.value)}
                    placeholder={feishuSummary?.hasSecret ? "已配置加密密钥（如需替换请重新输入）" : "可选 HMAC Secret"}
                    style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                  />
                </div>
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontSize: 12, color: "var(--text-muted)" }}>工作台跳转 Base URL</label>
                  <input
                    type="url"
                    value={feishuBaseUrlInput}
                    onChange={(e) => setFeishuBaseUrlInput(e.target.value)}
                    placeholder="https://your-awp-host:port"
                    style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                  />
                </div>
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                自建应用模式通过飞书 OpenAPI 发送交互卡片并接收原生按钮回调（群自定义机器人仅支持链接跳转）。
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    App ID {feishuSummary?.appIdMasked ? `（当前：${feishuSummary.appIdMasked}，留空保持不变）` : ""}
                  </label>
                  <input
                    type="text"
                    data-pi-feishu-app-id="true"
                    value={feishuAppIdInput}
                    onChange={(e) => setFeishuAppIdInput(e.target.value)}
                    placeholder={feishuSummary?.appIdMasked || "输入飞书自建应用 App ID"}
                    style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                  />
                </div>
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    App Secret {feishuSummary?.hasAppSecret ? "（已保存，留空保持不变）" : ""}
                  </label>
                  <input
                    type="password"
                    data-pi-feishu-app-secret="true"
                    value={feishuAppSecretInput}
                    onChange={(e) => setFeishuAppSecretInput(e.target.value)}
                    placeholder={feishuSummary?.hasAppSecret ? "已配置 App Secret（如需替换请重新输入）" : "输入 App Secret"}
                    style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                  />
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "160px 1fr 1fr", gap: 10 }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontSize: 12, color: "var(--text-muted)" }}>接收 ID 类型</label>
                  <select
                    data-pi-feishu-receive-type="true"
                    value={feishuReceiveIdType}
                    onChange={(e) => setFeishuReceiveIdType(e.target.value as FeishuReceiveIdType)}
                    style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                  >
                    <option value="chat_id">chat_id（群聊）</option>
                    <option value="open_id">open_id</option>
                    <option value="user_id">user_id</option>
                    <option value="union_id">union_id</option>
                    <option value="email">email</option>
                  </select>
                </div>
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    接收目标 ID {feishuSummary?.receiveIdMasked ? `（当前：${feishuSummary.receiveIdMasked}）` : ""}
                  </label>
                  <input
                    type="text"
                    data-pi-feishu-receive-id="true"
                    value={feishuReceiveIdInput}
                    onChange={(e) => setFeishuReceiveIdInput(e.target.value)}
                    placeholder={feishuSummary?.receiveIdMasked || "输入目标 chat_id / open_id"}
                    style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                  />
                </div>
                <div style={{ display: "grid", gap: 6 }}>
                  <label style={{ fontSize: 12, color: "var(--text-muted)" }}>工作台跳转 Base URL</label>
                  <input
                    type="url"
                    value={feishuBaseUrlInput}
                    onChange={(e) => setFeishuBaseUrlInput(e.target.value)}
                    placeholder="https://your-awp-host:port"
                    style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
                  />
                </div>
              </div>
            </>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ display: "grid", gap: 6 }}>
              <label style={{ fontSize: 12, color: "var(--text-muted)" }}>
                回调校验 Token {feishuSummary?.hasCallbackToken ? "（已保存，留空保持不变）" : "（未配置时回调端点 fail-closed 返回 503）"}
              </label>
              <input
                type="password"
                data-pi-feishu-callback-token="true"
                value={feishuCallbackTokenInput}
                onChange={(e) => setFeishuCallbackTokenInput(e.target.value)}
                placeholder={feishuSummary?.hasCallbackToken ? "已配置 Verification Token（如需替换请重新输入）" : "Feishu Verification Token（必填以开启回调）"}
                style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
              />
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              <label style={{ fontSize: 12, color: "var(--text-muted)" }}>
                回调 Encrypt Key {feishuSummary?.hasCallbackEncryptKey ? "（已保存，留空保持不变）" : "（可选，开启 AES-256-CBC 与 X-Lark-Signature）"}
              </label>
              <input
                type="password"
                data-pi-feishu-encrypt-key="true"
                value={feishuCallbackEncryptKeyInput}
                onChange={(e) => setFeishuCallbackEncryptKeyInput(e.target.value)}
                placeholder={feishuSummary?.hasCallbackEncryptKey ? "已配置 Encrypt Key（如需替换请重新输入）" : "可选 Feishu Encrypt Key"}
                style={{ width: "100%", padding: "6px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
              />
            </div>
          </div>
          {feishuMessageFormat === "interactive" ? (
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              交互卡片回调路径：<code style={{ userSelect: "all" }}>{feishuSummary?.callbackPath ?? "/api/notifications/feishu/callback"}</code>（未配 Token 自动 fail-closed，支持 Encrypt Key 解密与一次性 HMAC 防重放）
            </div>
          ) : null}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, fontSize: 12 }}>
            {(
              [
                ["durableCompleted", "任务完成（队列全部完成后通知）"],
                ["durableFailed", "任务失败"],
                ["swarmCompleted", "Swarm 完成"],
                ["swarmFailed", "Swarm 失败"],
                ["swarmDecisionNeeded", "Swarm 等待决策"],
                ["codexAttention", "Codex 待确认"],
                ["askUserPending", "Pi 交互提问（ask_user）"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={feishuEvents[key] !== false}
                  disabled={feishuBusy !== "idle"}
                  onChange={(e) => handleFeishuEventToggle(key, e.target.checked)}
                />
                <span>{label}</span>
              </label>
            ))}
            <label
              style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--text-muted)" }}
              title="长任务（含排队批处理总耗时）达到该秒数后才发完成提醒；填 0 表示每次均提醒，失败始终提醒"
            >
              <span>完成阈值</span>
              <input
                type="number"
                data-pi-feishu-min-duration="true"
                min={0}
                max={3600}
                step={1}
                value={feishuMinDurationSecInput}
                disabled={feishuBusy !== "idle"}
                onChange={(e) => setFeishuMinDurationSecInput(e.target.value)}
                style={{ width: 64, padding: "3px 6px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-input)", color: "var(--text)" }}
              />
              <span>秒</span>
            </label>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <ConfigButton
              size="small"
              variant="primary"
              data-pi-feishu-save="true"
              disabled={feishuBusy !== "idle"}
              onClick={() => void submitFeishuSave(buildFullFeishuPayload(), { clearInputs: true, successMessage: "飞书配置已保存" })}
            >
              {feishuBusy === "saving" ? "保存中…" : "保存飞书配置"}
            </ConfigButton>
            <ConfigButton
              size="small"
              variant="secondary"
              data-pi-feishu-test="true"
              disabled={feishuBusy !== "idle" || !feishuSummary?.configured}
              onClick={async () => {
                setFeishuBusy("testing");
                setFeishuStatusMessage("");
                setFeishuStatusError(false);
                try {
                  const res = await fetch("/api/notifications/feishu", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "test" }),
                  });
                  const data = (await res.json()) as { ok?: boolean; outcome?: { reason?: string }; summary?: FeishuNotificationSummary; error?: string };
                  if (data.summary) {
        setFeishuSummary(data.summary);
        if (typeof data.summary.minDurationSeconds === "number" && Number.isFinite(data.summary.minDurationSeconds)) {
          setFeishuMinDurationSecInput(String(data.summary.minDurationSeconds));
        }
      }
                  if (!res.ok || !data.ok) throw new Error(data.error || `发送失败（${data.outcome?.reason || res.status}）`);
                  setFeishuStatusMessage("测试通知已发送至飞书");
                } catch (err) {
                  setFeishuStatusError(true);
                  setFeishuStatusMessage(err instanceof Error ? err.message : "发送测试通知失败");
                } finally {
                  setFeishuBusy("idle");
                }
              }}
            >
              {feishuBusy === "testing" ? "发送中…" : "发送测试通知"}
            </ConfigButton>
            {feishuStatusMessage ? (
              <span data-pi-feishu-feedback="true" style={{ fontSize: 12, color: feishuStatusError ? "#f87171" : "var(--accent)" }}>
                {feishuStatusMessage}
              </span>
            ) : null}
          </div>
        </div>
      </section>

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
