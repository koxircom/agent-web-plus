"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ConfigButton, ConfigField, ConfigSwitch } from "./SettingsUi";
import { CodexCliUpgradeControl } from "./CodexCliUpgradeControl";

type NativeCodexPermissionPolicy = "ask" | "bypass";

interface NativeCodexPublicSettings {
  enabled: boolean;
  mode: "native" | "bridge";
  binaryPath: string;
  homeDir: string;
  permissionPolicy: NativeCodexPermissionPolicy;
  defaultModel: string;
  defaultReasoningEffort: string;
  baseUrl: string;
  hasApiKey: boolean;
  sharePiModels: boolean;
}

interface NativeCodexSharedEnvSummary {
  sshTarget: string | null;
  sshHostAliases: string[];
  linkedSkillCount: number;
  mcpServerNames: string[];
  piSharedProviderNames?: string[];
}

interface NativeCodexEnvironmentStatus {
  installed: boolean;
  binaryPath: string;
  version: string | null;
  authenticated: boolean;
  account: { type: string; email?: string | null; planType?: string | null; workspaceName?: string | null } | null;
  authReason: string | null;
  models: Array<{ id: string; name: string; supportedReasoningEfforts: string[] }>;
  currentModelId: string | null;
  currentThinkingLevel: string | null;
  sharedEnv: NativeCodexSharedEnvSummary | null;
  settings: NativeCodexPublicSettings;
  error?: string;
}

interface LoginFlowSnapshot {
  flowId: string;
  kind: "device" | "oauth";
  verificationUrl: string | null;
  userCode: string | null;
  authUrl: string | null;
  completed: boolean;
  success: boolean;
  error: string | null;
}

const INPUT_STYLE: CSSProperties = {
  width: "100%",
  maxWidth: 460,
  minHeight: 34,
  padding: "6px 9px",
  color: "var(--text)",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 6,
  fontSize: 12,
};

function notifySidebarCodexNativeChanged(enabled: boolean, mode: "native" | "bridge") {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("awp:codex-native-settings-updated", { detail: { enabled, mode } }));
  }
}

export function CodexNativeExecutionEngineSection({
  embedded = false,
  onStatusChange,
}: {
  embedded?: boolean;
  onStatusChange?: (info: { enabled: boolean; installed: boolean; authenticated: boolean; version: string | null }) => void;
} = {}) {
  const [settings, setSettings] = useState<NativeCodexPublicSettings>({
    enabled: true,
    mode: "native",
    binaryPath: "",
    homeDir: "",
    permissionPolicy: "bypass",
    defaultModel: "",
    defaultReasoningEffort: "high",
    baseUrl: "",
    hasApiKey: false,
    sharePiModels: true,
  });
  const [status, setStatus] = useState<NativeCodexEnvironmentStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [loginFlow, setLoginFlow] = useState<LoginFlowSnapshot | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const logoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [apiKeyInput, setApiKeyInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [binaryInput, setBinaryInput] = useState("");

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  const applyPayload = useCallback((data: {
    settings?: NativeCodexPublicSettings;
    status?: NativeCodexEnvironmentStatus;
    loginFlow?: LoginFlowSnapshot | null;
  }) => {
    if (data.settings) {
      setSettings(data.settings);
      setBaseUrlInput(data.settings.baseUrl);
      setBinaryInput(data.settings.binaryPath);
      notifySidebarCodexNativeChanged(data.settings.enabled, data.settings.mode);
    }
    if (data.status) {
      setStatus(data.status);
    }
    if (data.loginFlow !== undefined) {
      setLoginFlow(data.loginFlow && !data.loginFlow.completed ? data.loginFlow : null);
    }
    if (data.settings || data.status) {
      onStatusChangeRef.current?.({
        enabled: data.settings?.enabled ?? data.status?.settings.enabled ?? true,
        installed: data.status?.installed ?? false,
        authenticated: data.status?.authenticated ?? false,
        version: data.status?.version ?? null,
      });
    }
  }, []);

  const loadStatus = useCallback(async (probe = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/execution-engines/codex-native${probe ? "?probe=1" : ""}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || `读取内置 Codex 状态失败 (${res.status})`);
      applyPayload(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [applyPayload]);

  useEffect(() => {
    void loadStatus(false);
    return () => {
      if (logoutTimerRef.current) clearTimeout(logoutTimerRef.current);
    };
  }, [loadStatus]);

  // Poll active Device Code / OAuth login flow until completed
  useEffect(() => {
    if (!loginFlow || loginFlow.completed) return;
    const timer = window.setInterval(() => {
      void fetch(`/api/execution-engines/codex-native?loginFlowId=${encodeURIComponent(loginFlow.flowId)}`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { flow?: LoginFlowSnapshot | null; status?: NativeCodexEnvironmentStatus; settings?: NativeCodexPublicSettings } | null) => {
          if (!data) return;
          if (!data.flow) {
            setLoginFlow(null);
            return;
          }
          if (data.flow.completed) {
            setLoginFlow(null);
            if (data.flow.success) {
              applyPayload({ status: data.status, settings: data.settings });
              setNotice("内置 Codex 官方登录已完成。");
            } else {
              setError(data.flow.error || "Codex 登录未完成，请重试");
            }
          } else {
            setLoginFlow(data.flow);
          }
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(timer);
  }, [loginFlow, applyPayload]);

  const savePatch = async (patch: Record<string, unknown>, successMsg: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/codex-native", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || `保存失败 (${res.status})`);
      applyPayload(data);
      setNotice(successMsg);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const startDeviceLogin = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/codex-native", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "device_login_start" }),
      });
      const data = await res.json().catch(() => null) as { flow?: LoginFlowSnapshot; error?: string } | null;
      if (!res.ok || !data?.flow) throw new Error(data?.error || `启动设备码登录失败 (${res.status})`);
      setLoginFlow(data.flow);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const cancelLogin = async () => {
    if (!loginFlow) return;
    await fetch("/api/execution-engines/codex-native", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "login_cancel", flowId: loginFlow.flowId }),
    }).catch(() => {});
    setLoginFlow(null);
  };

  const saveApiKeyAuth = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/codex-native", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "api_key_login",
          apiKey: apiKeyInput.trim(),
          baseUrl: baseUrlInput.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || "保存 API Key 失败");
      setApiKeyInput("");
      applyPayload(data);
      setNotice("API Key / 端点认证已保存并生效。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutClick = async () => {
    if (!confirmLogout) {
      setConfirmLogout(true);
      if (logoutTimerRef.current) clearTimeout(logoutTimerRef.current);
      logoutTimerRef.current = setTimeout(() => setConfirmLogout(false), 4500);
      return;
    }
    setConfirmLogout(false);
    if (logoutTimerRef.current) clearTimeout(logoutTimerRef.current);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/codex-native", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || "退出认证失败");
      applyPayload(data);
      setNotice("已退出内置 Codex 认证。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const syncSharedEnvNow = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/codex-native", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_shared_env" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || "同步共享环境失败");
      applyPayload(data);
      setNotice("共享 Skills / SSH / 规则 / 记忆 / MCP 已同步。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const accountBadge = status?.account?.email
    ? status.account.email
    : status?.account?.type === "pi-shared"
      ? "Pi 共享模型"
      : status?.account?.type === "custom"
        ? "自定义端点"
        : status?.account?.type === "apiKey"
          ? "API Key"
          : null;
  const hasDirectCodexAuth = Boolean(status?.authenticated && status.account?.type !== "pi-shared");

  const statusBadge = !status
    ? { label: loading ? "检测中…" : "未知", color: "var(--text-muted)" }
    : !status.installed
      ? { label: "未安装 CLI", color: "var(--settings-danger, #dc2626)" }
      : status.authenticated
        ? { label: `已就绪 · v${status.version ?? "?"}${accountBadge ? ` (${accountBadge})` : ""}`, color: "var(--settings-success, #15803d)" }
        : { label: `未登录 · v${status.version ?? "?"}`, color: "#d97706" };

  const shared = status?.sharedEnv;

  return (
    <div style={embedded ? { paddingTop: 4 } : { marginTop: 22, paddingTop: 18, borderTop: "1px solid var(--border)" }} data-testid="codex-native-engine-settings">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>内置 Codex</h3>
          <span style={{ fontSize: 11, fontWeight: 600, color: statusBadge.color }}>{statusBadge.label}</span>
        </div>
        <ConfigSwitch
          checked={settings.enabled}
          disabled={busy || loading}
          label="在 Agent 切换菜单中启用 Codex"
          onChange={(enabled) => void savePatch({ enabled }, enabled ? "已启用内置 Codex" : "已停用内置 Codex")}
        />
      </div>

      {error && <div role="alert" style={{ marginBottom: 10, fontSize: 12, color: "var(--settings-danger, #dc2626)", overflowWrap: "anywhere" }}>{error}</div>}
      {notice && <div role="status" style={{ marginBottom: 10, fontSize: 12, color: "var(--settings-success, #15803d)" }}>{notice}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12, marginBottom: 14, maxWidth: 680 }}>
        <ConfigField label="工具权限策略">
          <select
            aria-label="内置 Codex 工具权限策略"
            value={settings.permissionPolicy}
            disabled={busy || loading}
            onChange={(e) => void savePatch({ permissionPolicy: e.target.value }, "Codex 权限策略已保存")}
            style={INPUT_STYLE}
          >
            <option value="bypass">全部自动确认（免人工审批）</option>
            <option value="ask">每次操作均需人工确认</option>
          </select>
        </ConfigField>

        <ConfigField label="默认 Codex 模型">
          <select
            aria-label="默认 Codex 模型"
            value={settings.defaultModel}
            disabled={busy || loading || (status?.models?.length ?? 0) === 0}
            onChange={(e) => void savePatch({ defaultModel: e.target.value }, "默认 Codex 模型已保存")}
            style={INPUT_STYLE}
          >
            <option value="">跟随 CLI 默认</option>
            {(status?.models ?? []).map((m) => (
              <option key={m.id} value={m.id}>{m.name || m.id}</option>
            ))}
          </select>
        </ConfigField>

        <ConfigField label="默认推理强度">
          <select
            aria-label="默认推理强度"
            value={settings.defaultReasoningEffort}
            disabled={busy || loading}
            onChange={(e) => void savePatch({ defaultReasoningEffort: e.target.value }, "默认推理强度已保存")}
            style={INPUT_STYLE}
          >
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="xhigh">xhigh</option>
          </select>
        </ConfigField>
      </div>

      <div style={{ marginBottom: 12 }}>
        <ConfigSwitch
          checked={settings.sharePiModels !== false}
          disabled={busy || loading}
          label="共享 Pi Agent 模型（自动排除 Google 账号登录模型）"
          onChange={(sharePiModels) => void savePatch({ sharePiModels }, sharePiModels ? "已开启 Pi 模型共享" : "已关闭 Pi 模型共享")}
        />
      </div>

      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        {!hasDirectCodexAuth ? (
          <ConfigButton variant="primary" size="small" disabled={busy || loading || !status?.installed} onClick={() => void startDeviceLogin()}>
            ChatGPT 设备码登录
          </ConfigButton>
        ) : (
          <ConfigButton size="small" disabled={busy} onClick={() => void handleLogoutClick()}>
            {confirmLogout ? "确认退出认证" : "退出认证"}
          </ConfigButton>
        )}
        <ConfigButton size="small" disabled={busy || loading} onClick={() => void loadStatus(true)}>
          重新检测
        </ConfigButton>
        <CodexCliUpgradeControl
          onStatusUpdate={(cliNext) => {
            if (cliNext.installed && !status?.installed) {
              void loadStatus(true);
            }
          }}
        />
      </div>

      {loginFlow && (loginFlow.verificationUrl || loginFlow.authUrl) && (
        <div style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 6, marginBottom: 12, maxWidth: 620, fontSize: 12 }}>
          {loginFlow.verificationUrl && loginFlow.userCode ? (
            <div style={{ display: "grid", gap: 6 }}>
              <div>
                打开{" "}
                <a href={loginFlow.verificationUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
                  {loginFlow.verificationUrl}
                </a>{" "}
                并输入一次性设备码：
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <code style={{ fontSize: 16, fontWeight: 700, letterSpacing: "0.1em", padding: "3px 8px", borderRadius: 4, background: "var(--bg)", border: "1px solid var(--border)" }}>
                  {loginFlow.userCode}
                </code>
                <span style={{ color: "var(--text-muted)" }}>等待授权完成中…</span>
                <ConfigButton size="small" onClick={() => void cancelLogin()}>取消</ConfigButton>
              </div>
            </div>
          ) : loginFlow.authUrl ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <a href={loginFlow.authUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
                打开 ChatGPT 授权页
              </a>
              <ConfigButton size="small" onClick={() => void cancelLogin()}>取消</ConfigButton>
            </div>
          ) : null}
        </div>
      )}

      {shared && (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, fontSize: 11.5, color: "var(--text-muted)", marginBottom: 10 }}>
          <span>三引擎共享：</span>
          <span>Skills {shared.linkedSkillCount} 项</span>
          <span>· SSH {shared.sshTarget ? (shared.sshHostAliases.length > 0 ? shared.sshHostAliases.slice(0, 4).join("/") : "已连通") : "未配置"}</span>
          <span>· 规则 &amp; 记忆互通</span>
          {shared.mcpServerNames.length > 0 && <span>· MCP {shared.mcpServerNames.length} 项</span>}
          {shared.piSharedProviderNames && shared.piSharedProviderNames.length > 0 && (
            <span>· Pi 模型提供方 {shared.piSharedProviderNames.length} 个</span>
          )}
        </div>
      )}

      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-muted)" }}>
          高级选项（API Key / 代理端点 / 共享同步 / CLI 路径）
        </summary>
        <div style={{ marginTop: 10, display: "grid", gap: 10, maxWidth: 540 }}>
          <ConfigField label="自定义 API Base URL（可选，如自托管代理端点：http://127.0.0.1:8317/v1；留空走官方）">
            <input
              type="url"
              aria-label="内置 Codex 自定义 Base URL"
              placeholder="留空走 OpenAI 官方端点"
              value={baseUrlInput}
              disabled={busy}
              onChange={(e) => setBaseUrlInput(e.target.value)}
              style={INPUT_STYLE}
            />
          </ConfigField>

          <ConfigField label={settings.hasApiKey ? "OpenAI / 代理 API Key（已配置，留空保留）" : "OpenAI / 代理 API Key（可选，替代 ChatGPT OAuth）"}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                type="password"
                aria-label="内置 Codex API Key"
                placeholder={settings.hasApiKey ? "已保存，输入新 Key 可覆盖" : "sk-..."}
                value={apiKeyInput}
                disabled={busy}
                onChange={(e) => setApiKeyInput(e.target.value)}
                style={{ ...INPUT_STYLE, flex: "1 1 220px" }}
              />
              <ConfigButton
                size="small"
                variant="primary"
                disabled={busy || (!apiKeyInput.trim() && baseUrlInput.trim() === settings.baseUrl)}
                onClick={() => {
                  if (apiKeyInput.trim()) void saveApiKeyAuth();
                  else void savePatch({ baseUrl: baseUrlInput.trim() }, "API Base URL 已更新");
                }}
              >
                保存端点/Key
              </ConfigButton>
              {(settings.hasApiKey || settings.baseUrl) && (
                <ConfigButton
                  size="small"
                  disabled={busy}
                  onClick={() => void savePatch({ clearApiKey: true, baseUrl: "" }, "已清除 API Key 与自定义端点")}
                >
                  清除
                </ConfigButton>
              )}
            </div>
          </ConfigField>

          <ConfigField label="Codex CLI 可执行路径（留空自动探测）">
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                aria-label="Codex CLI 路径"
                value={binaryInput}
                disabled={busy}
                onChange={(e) => setBinaryInput(e.target.value)}
                style={{ ...INPUT_STYLE, flex: "1 1 220px" }}
              />
              <ConfigButton
                size="small"
                disabled={busy || binaryInput.trim() === settings.binaryPath}
                onClick={() => void savePatch({ binaryPath: binaryInput.trim() }, "CLI 路径已保存")}
              >
                保存路径
              </ConfigButton>
            </div>
          </ConfigField>

          <div>
            <ConfigButton size="small" disabled={busy || loading} onClick={() => void syncSharedEnvNow()}>
              立即同步三引擎共享环境
            </ConfigButton>
          </div>
        </div>
      </details>
    </div>
  );
}
