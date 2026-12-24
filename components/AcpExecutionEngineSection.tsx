"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ConfigButton, ConfigField, ConfigSwitch } from "./SettingsUi";
import { AcpCliUpgradeControl } from "./AcpCliUpgradeControl";
import { splitCompositeAcpModelId } from "@/lib/execution-engines/acp-projection";

type AcpPermissionPolicy = "ask" | "accept-edits" | "bypass";

interface AcpProfile {
  id: string;
  name: string;
  binaryPath: string;
  homeDir: string;
  permissionPolicy: AcpPermissionPolicy;
  sandbox: boolean;
  defaultModel: string;
  defaultCwd?: string;
  remote?: boolean;
}

interface AcpPublicSettings {
  enabled: boolean;
  activeProfileId?: string;
  profiles?: AcpProfile[];
  binaryPath: string;
  homeDir: string;
  permissionPolicy: AcpPermissionPolicy;
  sandbox: boolean;
  defaultModel: string;
  defaultCwd?: string;
  remote?: boolean;
  hasApiKey: boolean;
}

interface AcpEnvironmentStatus {
  installed: boolean;
  binaryPath: string;
  version: string | null;
  authenticated: boolean;
  authReason: string | null;
  agentInfo: { name: string; version: string } | null;
  models: Array<{ id: string; name: string }>;
  currentModelId: string | null;
  settings: AcpPublicSettings;
  error?: string;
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

function notifySidebarAcpChanged(settings: AcpPublicSettings, profileChanged = false) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("awp:acp-settings-updated", {
      detail: {
        enabled: settings.enabled,
        activeProfileId: settings.activeProfileId ?? null,
        defaultCwd: settings.defaultCwd ?? null,
        remote: Boolean(settings.remote),
        profileChanged,
      },
    }));
  }
}

export function AcpExecutionEngineSection({
  embedded = false,
  onStatusChange,
}: {
  embedded?: boolean;
  onStatusChange?: (info: { enabled: boolean; installed: boolean; authenticated: boolean; version: string | null }) => void;
} = {}) {
  const [settings, setSettings] = useState<AcpPublicSettings>({
    enabled: false,
    binaryPath: "",
    homeDir: "",
    permissionPolicy: "ask",
    sandbox: false,
    defaultModel: "",
    hasApiKey: false,
  });
  const [status, setStatus] = useState<AcpEnvironmentStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Official Google OAuth 2-step flow
  const [oauthFlowId, setOauthFlowId] = useState<string | null>(null);
  const [oauthUrl, setOauthUrl] = useState<string | null>(null);
  const [oauthCode, setOauthCode] = useState("");
  const [confirmLogout, setConfirmLogout] = useState(false);
  const logoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Advanced settings
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [binaryInput, setBinaryInput] = useState("");

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const activeProfileIdRef = useRef<string | null>(null);
  activeProfileIdRef.current = settings.activeProfileId ?? null;

  const applyPayload = useCallback((data: { settings?: AcpPublicSettings; status?: AcpEnvironmentStatus }) => {
    if (data.settings) {
      setSettings(data.settings);
      setBinaryInput(data.settings.binaryPath);
      const prevProfile = activeProfileIdRef.current;
      const nextProfile = data.settings.activeProfileId ?? null;
      activeProfileIdRef.current = nextProfile;
      notifySidebarAcpChanged(data.settings, Boolean(prevProfile && nextProfile && prevProfile !== nextProfile));
    }
    if (data.status) {
      setStatus(data.status);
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
      const res = await fetch(`/api/execution-engines/acp${probe ? "?probe=1" : ""}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || `读取 ACP 状态失败 (${res.status})`);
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

  const savePatch = async (patch: Record<string, unknown>, successMsg: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/acp", {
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

  const startOAuth = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/acp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "oauth_start" }),
      });
      const data = await res.json().catch(() => null) as { flowId?: string; authUrl?: string | null; error?: string } | null;
      if (!res.ok || !data?.flowId) throw new Error(data?.error || `启动官方登录失败 (${res.status})`);
      setOauthFlowId(data.flowId);
      setOauthUrl(data.authUrl ?? null);
      setOauthCode("");
      if (!data.authUrl) setError("未检测到授权链接，请重试或检查容器网络。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const submitOAuthCode = async () => {
    if (!oauthFlowId || !oauthCode.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/execution-engines/acp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "oauth_code", flowId: oauthFlowId, codeOrUrl: oauthCode.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Google 授权验证未通过");
      setOauthFlowId(null);
      setOauthUrl(null);
      setOauthCode("");
      applyPayload(data);
      setNotice("Antigravity CLI 官方认证已完成。");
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
      const res = await fetch("/api/execution-engines/acp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || "退出认证失败");
      applyPayload(data);
      setNotice("已退出 Antigravity 官方认证。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const statusBadge = !status
    ? { label: loading ? "检测中…" : "未知", color: "var(--text-muted)" }
    : !status.installed
      ? { label: "未安装 CLI", color: "var(--settings-danger, #dc2626)" }
      : status.authenticated
        ? { label: `已认证 · v${status.version ?? "?"}`, color: "var(--settings-success, #15803d)" }
        : { label: `未认证 · v${status.version ?? "?"}`, color: "#d97706" };

  return (
    <div style={embedded ? { paddingTop: 4 } : { marginTop: 22, paddingTop: 18, borderTop: "1px solid var(--border)" }} data-testid="acp-engine-settings">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Antigravity</h3>
          <span style={{ fontSize: 11, fontWeight: 600, color: statusBadge.color }}>{statusBadge.label}</span>
        </div>
        <ConfigSwitch
          checked={settings.enabled}
          disabled={busy || loading}
          label="在 Agent 切换菜单中启用 Antigravity"
          onChange={(enabled) => void savePatch({ enabled }, enabled ? "已启用 Antigravity" : "已停用 Antigravity")}
        />
      </div>

      {settings.profiles && settings.profiles.length > 0 && (
        <div
          role="group"
          aria-label="Antigravity 运行环境"
          data-testid="acp-profile-switcher"
          style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 12 }}
        >
          {settings.profiles.map((profile) => {
            const active = profile.id === settings.activeProfileId;
            return (
              <ConfigButton
                key={profile.id}
                size="small"
                variant={active ? "primary" : "secondary"}
                aria-pressed={active}
                disabled={busy || loading || active}
                title={`${profile.binaryPath} · ${profile.homeDir}`}
                onClick={() => void savePatch({ activeProfileId: profile.id }, `已切换至「${profile.name}」`)}
              >
                {profile.name}
              </ConfigButton>
            );
          })}
        </div>
      )}

      {error && <div role="alert" style={{ marginBottom: 10, fontSize: 12, color: "var(--settings-danger, #dc2626)", overflowWrap: "anywhere" }}>{error}</div>}
      {notice && <div role="status" style={{ marginBottom: 10, fontSize: 12, color: "var(--settings-success, #15803d)" }}>{notice}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, marginBottom: 14, maxWidth: 680 }}>
        <ConfigField label="工具权限策略">
          <select
            aria-label="ACP 工具权限策略"
            value={settings.permissionPolicy}
            disabled={busy || loading}
            onChange={(e) => void savePatch({ permissionPolicy: e.target.value }, "ACP 权限策略已保存")}
            style={INPUT_STYLE}
          >
            <option value="ask">每次操作均需人工确认</option>
            <option value="accept-edits">编辑类操作自动确认，其余询问</option>
            <option value="bypass">全部自动确认（免人工审批）</option>
          </select>
        </ConfigField>

        <ConfigField label="默认 ACP 模型">
          <select
            aria-label="默认 ACP 模型"
            value={(() => {
              const raw = settings.defaultModel;
              if (!raw || !status?.models?.length || status.models.some((m) => m.id === raw)) return raw;
              const base = splitCompositeAcpModelId(raw).baseModelId;
              return status.models.some((m) => m.id === base) ? base : raw;
            })()}
            disabled={busy || loading || (status?.models?.length ?? 0) === 0}
            onChange={(e) => void savePatch({ defaultModel: e.target.value }, "默认 ACP 模型已保存")}
            style={INPUT_STYLE}
          >
            <option value="">跟随 CLI 默认</option>
            {(status?.models ?? []).map((m) => (
              <option key={m.id} value={m.id}>{m.name || m.id}</option>
            ))}
          </select>
        </ConfigField>
      </div>

      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        {!status?.authenticated ? (
          <ConfigButton variant="primary" size="small" disabled={busy || loading || !status?.installed} onClick={() => void startOAuth()}>
            使用官方 Google 账号登录
          </ConfigButton>
        ) : (
          <ConfigButton size="small" disabled={busy} onClick={() => void handleLogoutClick()}>
            {confirmLogout ? "确认退出认证" : "退出官方认证"}
          </ConfigButton>
        )}
        <ConfigButton size="small" disabled={busy || loading} onClick={() => void loadStatus(true)}>
          重新检测
        </ConfigButton>
        <AcpCliUpgradeControl
          variant="inline"
          onStatusUpdate={(cliNext) => {
            if (cliNext.installed && !status?.installed) {
              void loadStatus(true);
            }
          }}
        />
        {settings.hasApiKey && (
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>已配置 Gemini API Key</span>
        )}
      </div>

      {oauthUrl && (
        <div style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 6, marginBottom: 12, maxWidth: 620 }}>
          <div style={{ fontSize: 12, marginBottom: 6 }}>
            <a href={oauthUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
              点击打开官方 Google 登录授权页
            </a>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              aria-label="Google 官方授权码或回调链接"
              placeholder="粘贴授权码或回调 URL"
              value={oauthCode}
              disabled={busy}
              onChange={(e) => setOauthCode(e.target.value)}
              style={{ ...INPUT_STYLE, flex: "1 1 240px" }}
            />
            <ConfigButton variant="primary" size="small" disabled={busy || !oauthCode.trim()} onClick={() => void submitOAuthCode()}>
              提交授权码
            </ConfigButton>
          </div>
        </div>
      )}

      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-muted)" }}>高级选项（API Key / 沙箱 / CLI 路径）</summary>
        <div style={{ marginTop: 10, display: "grid", gap: 10, maxWidth: 520 }}>
          <ConfigSwitch
            checked={settings.sandbox}
            disabled={busy || loading}
            label="启用 agy --sandbox 隔离运行"
            onChange={(sandbox) => void savePatch({ sandbox }, "沙箱设置已更新")}
          />
          <ConfigField label="官方 Gemini API Key（可选，独立于 OAuth）">
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                type="password"
                aria-label="ACP Gemini API Key"
                placeholder={settings.hasApiKey ? "已保存（输入新值以覆盖）" : "AIza..."}
                value={apiKeyInput}
                disabled={busy}
                onChange={(e) => setApiKeyInput(e.target.value)}
                style={{ ...INPUT_STYLE, flex: "1 1 220px" }}
              />
              <ConfigButton
                size="small"
                disabled={busy || !apiKeyInput.trim()}
                onClick={() => {
                  const key = apiKeyInput.trim();
                  setApiKeyInput("");
                  void savePatch({ apiKey: key }, "Gemini API Key 已保存");
                }}
              >
                保存 Key
              </ConfigButton>
              {settings.hasApiKey && (
                <ConfigButton size="small" disabled={busy} onClick={() => void savePatch({ clearApiKey: true }, "已清除 API Key")}>
                  清除
                </ConfigButton>
              )}
            </div>
          </ConfigField>
          <ConfigField label="CLI 路径（agy）">
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                aria-label="Antigravity CLI 路径"
                placeholder={status?.binaryPath || "/root/.pi/agent/bin/agy"}
                value={binaryInput}
                disabled={busy}
                onChange={(e) => setBinaryInput(e.target.value)}
                style={{ ...INPUT_STYLE, flex: "1 1 220px" }}
              />
              <ConfigButton
                size="small"
                disabled={busy}
                onClick={() => void savePatch({ binaryPath: binaryInput.trim() }, "CLI 路径已保存")}
              >
                保存路径
              </ConfigButton>
            </div>
          </ConfigField>
        </div>
      </details>
    </div>
  );
}
