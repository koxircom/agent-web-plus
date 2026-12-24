"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
} from "../SettingsUi";
import {
  EnabledModelsProviderSwitch,
  EnabledModelsSection,
  type EnabledModelsController,
} from "../EnabledModelsSection";
import { OAuthPastePanel } from "../OAuthPastePanel";
import { ProviderIcon } from "../ProviderIcon";
import { ProviderUsageSummary } from "../ProviderUsageSummary";
import type { ApiKeyProvider, OAuthLoginState, OAuthProvider } from "./models-config-types";
import { SectionTitle, SecretTextInput } from "./ModelsConfigFields";

// ── OAuth detail ──────────────────────────────────────────────────────────────

export function OAuthDetail({ provider, onRefresh, enabledModels }: {
  provider: OAuthProvider; onRefresh: () => void; enabledModels: EnabledModelsController;
}) {
  const [loginState, setLoginState] = useState<OAuthLoginState>({ phase: "idle" });
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<{ message: string; links: { label: string; url: string }[] } | null>(null);
  const { locale, t } = useI18n();
  const isZh = locale.startsWith("zh");
  const [inputValue, setInputValue] = useState("");
  const [disconnecting, setDisconnecting] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isWorking = loginState.phase === "connecting" || loginState.phase === "progress" ||
    loginState.phase === "auth" || loginState.phase === "device_code" ||
    loginState.phase === "prompt" || loginState.phase === "select";
  const disconnectConfirm = useInlineConfirm({ disabled: disconnecting || isWorking });
  const resetDisconnectConfirm = disconnectConfirm.reset;

  useEffect(() => {
    if (loginState.phase === "auth" || loginState.phase === "prompt") {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [loginState.phase]);

  // Reset state when provider changes
  useEffect(() => {
    setLoginState({ phase: "idle" });
    setAuthUrl(null);
    setInfoNotice(null);
    setInputValue("");
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
  }, [provider.id]);

  useEffect(() => {
    resetDisconnectConfirm();
  }, [provider.id, provider.loggedIn, resetDisconnectConfirm]);

  useEffect(() => {
    return () => { eventSourceRef.current?.close(); };
  }, []);

  const handleLogin = useCallback(() => {
    eventSourceRef.current?.close();
    setLoginState({ phase: "connecting" });
    setAuthUrl(null);
    setInfoNotice(null);
    setInputValue("");

    const es = new EventSource(`/api/auth/login/${encodeURIComponent(provider.id)}`);
    eventSourceRef.current = es;

    es.onmessage = (e) => {
      const data = JSON.parse(e.data) as {
        type: string; url?: string; instructions?: string | null;
        token?: string; message?: string; placeholder?: string | null;
        userCode?: string; verificationUri?: string; intervalSeconds?: number | null; expiresInSeconds?: number | null;
        options?: { id: string; label: string }[];
        links?: { label: string; url: string }[];
      };
      if (data.type === "auth") {
        setAuthUrl(data.url ?? null);
        setLoginState({ phase: "auth", url: data.url!, instructions: data.instructions ?? null, token: data.token! });
        window.open(data.url!, "_blank", "noopener,noreferrer");
      } else if (data.type === "device_code") {
        setLoginState({
          phase: "device_code",
          userCode: data.userCode!,
          verificationUri: data.verificationUri!,
          intervalSeconds: data.intervalSeconds ?? null,
          expiresInSeconds: data.expiresInSeconds ?? null,
        });
        window.open(data.verificationUri!, "_blank", "noopener,noreferrer");
      } else if (data.type === "info") {
        setInfoNotice({
          message: data.message ?? "",
          links: Array.isArray(data.links) ? data.links : [],
        });
      } else if (data.type === "prompt_request") {
        setLoginState({ phase: "prompt", message: data.message!, placeholder: data.placeholder ?? null, token: data.token! });
      } else if (data.type === "select_request") {
        setLoginState({ phase: "select", message: data.message!, options: data.options ?? [], token: data.token! });
      } else if (data.type === "progress") {
        setLoginState({ phase: "progress", message: data.message! });
      } else if (data.type === "success") {
        es.close();
        setAuthUrl(null);
        setInfoNotice(null);
        setLoginState({ phase: "success" });
        onRefresh();
      } else if (data.type === "error") {
        es.close();
        setAuthUrl(null);
        setInfoNotice(null);
        setLoginState({ phase: "error", message: data.message! });
      } else if (data.type === "cancelled") {
        es.close();
        setAuthUrl(null);
        setInfoNotice(null);
        setLoginState({ phase: "idle" });
      }
    };
    es.onerror = () => {
      es.close();
      setLoginState((prev) => prev.phase === "success" ? prev : { phase: "error", message: "Connection lost" });
    };
  }, [provider.id, onRefresh]);

  const handleLogout = useCallback(async () => {
    if (disconnecting) return;
    setDisconnecting(true);
    try {
      const res = await fetch(`/api/auth/logout/${encodeURIComponent(provider.id)}`, { method: "POST" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        setLoginState({ phase: "error", message: d.error ?? `HTTP ${res.status}` });
        return;
      }
      setLoginState({ phase: "idle" });
      onRefresh();
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : "Network error" });
    } finally {
      setDisconnecting(false);
    }
  }, [disconnecting, provider.id, onRefresh]);

  const submitCode = useCallback(async (token: string, code: string) => {
    if (!code.trim()) return;
    setLoginState({ phase: "progress", message: "Verifying…" });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: code.trim() }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        setLoginState({ phase: "error", message: d.error ?? `Server error ${res.status}` });
        return;
      }
      setInputValue("");
      // Success path: SSE stream will emit "success" and update state
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : "Network error" });
    }
  }, [provider.id]);

  const submitSelection = useCallback(async (token: string, value: string) => {
    setLoginState({ phase: "progress", message: "Continuing…" });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: value }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        setLoginState({ phase: "error", message: d.error ?? `Server error ${res.status}` });
      }
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : "Network error" });
    }
  }, [provider.id]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: provider.loggedIn && loginState.phase === "idle" ? 0 : 16 }}>
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <ProviderIcon id={provider.id} size={18} />
            <SectionTitle>{provider.name}</SectionTitle>
            <span style={{ fontSize: 10, color: "var(--text-dim)", padding: "1px 6px", borderRadius: 999, border: "1px solid var(--ow-border, var(--border))", lineHeight: 1.4, flexShrink: 0 }}>
              {t("i18n.subscription")}
            </span>
          </div>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: provider.loggedIn ? "#4ade80" : "var(--border)", display: "inline-block" }} />
            <span style={{ fontSize: 11, color: provider.loggedIn ? "#4ade80" : "var(--text-dim)" }}>
               {provider.loggedIn ? t("i18n.connected") : t("i18n.notConnected")}
            </span>
          </div>
          {isWorking ? (
            <ConfigButton
              size="small"
              onClick={() => {
                eventSourceRef.current?.close();
                setAuthUrl(null);
                setInfoNotice(null);
                setLoginState({ phase: "idle" });
              }}
            >
              {t("i18n.cancel")}
            </ConfigButton>
          ) : (
            <>
              <ConfigButton
                variant="primary"
                size="small"
                onClick={handleLogin}
              >
                 {provider.loggedIn ? t("i18n.relogin") : t("i18n.login")}
              </ConfigButton>
              {provider.loggedIn && (() => {
                const confirmKey = `oauth:${provider.id}`;
                const isConfirming = disconnectConfirm.isConfirming(confirmKey);
                return (
                  <ConfigButton
                    variant="danger"
                    size="small"
                    data-inline-confirm-id={confirmKey}
                    className={isConfirming || disconnecting ? "is-confirming" : undefined}
                    disabled={disconnecting}
                    onClick={() => disconnectConfirm.armOrConfirm(confirmKey, () => { void handleLogout(); })}
                  >
                    {disconnecting ? t("i18n.removing") : isConfirming ? t("i18n.confirmDisconnect") : t("i18n.disconnect")}
                  </ConfigButton>
                );
              })()}
            </>
          )}
        </ConfigDetailActions>
      </ConfigDetailHeader>

      {/* Status */}
      <div style={{ minHeight: provider.loggedIn && loginState.phase === "idle" ? 0 : 48 }}>
        {loginState.phase === "idle" && (
          !provider.loggedIn && (
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              Connect your {provider.name} account.
            </p>
          )
        )}
        {loginState.phase === "connecting" && (
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>{t("i18n.openingBrowser")}</p>
        )}
        {loginState.phase === "select" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {loginState.message}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {loginState.options.map((option) => (
                <button
                  key={option.id}
                  onClick={() => submitSelection(loginState.token, option.id)}
                  style={{ padding: "6px 9px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left" }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {(loginState.phase === "auth" || loginState.phase === "prompt") && (() => {
          const openLoginUrl = loginState.phase === "auth" ? loginState.url : authUrl;
          const combinedHint = (openLoginUrl || infoNotice) ? (
            <>
              {openLoginUrl && (
                <span>
                  {isZh ? "如浏览器未自动打开或被拦截，" : "If the browser window did not open, "}
                  <a href={openLoginUrl} target="_blank" rel="noopener noreferrer">
                    {isZh ? "点此重新打开登录页" : "click here to open the login page"}
                  </a>
                  {isZh ? "。" : "."}
                </span>
              )}
              {infoNotice && (
                <span className="oauth-info-notice">
                  {infoNotice.message}
                  {infoNotice.links.map((link) => (
                    <span key={link.url}>
                      {" "}
                      <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a>
                    </span>
                  ))}
                </span>
              )}
            </>
          ) : undefined;
          return (
            <OAuthPastePanel
              message={loginState.phase === "auth"
                ? (isZh
                  ? "请在浏览器中完成登录，然后从地址栏复制回调链接并粘贴到下方。"
                  : "Complete sign-in in the browser, then copy the redirect URL from the address bar and paste it below.")
                : loginState.message}
              hint={combinedHint}
              value={inputValue}
              placeholder={loginState.phase === "auth" ? "http://localhost:1455/auth/callback?code=…" : (loginState.placeholder ?? (isZh ? "输入内容…" : "Enter value…"))}
              submitLabel={t("i18n.submit")}
              inputRef={inputRef}
              onValueChange={setInputValue}
              onSubmit={() => void submitCode(loginState.token, inputValue)}
            />
          );
        })()}
        {loginState.phase === "device_code" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {isZh ? "请打开验证页面并输入下方验证码：" : "Open the verification page and enter this code:"}
            </p>
            <div style={{ padding: "8px 10px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", fontSize: 16, fontWeight: 700, fontFamily: "var(--font-mono)", letterSpacing: 0 }}>
              {loginState.userCode}
            </div>
            <p style={{ margin: 0, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
              <a href={loginState.verificationUri} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
                {loginState.verificationUri}
              </a>
              {loginState.expiresInSeconds
                ? (isZh
                  ? ` 有效期约 ${Math.ceil(loginState.expiresInSeconds / 60)} 分钟。`
                  : ` Expires in ${Math.ceil(loginState.expiresInSeconds / 60)} minutes.`)
                : ""}
            </p>
          </div>
        )}
        {loginState.phase === "progress" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>{loginState.message}</p>
        )}
        {loginState.phase === "success" && (
             <p style={{ margin: 0, fontSize: 12, color: "#4ade80" }}>{t("i18n.connectedSuccessfully")}</p>
        )}
        {loginState.phase === "error" && (
          <p style={{ margin: 0, fontSize: 12, color: "#f87171" }}>{loginState.message}</p>
        )}
      </div>

      <ProviderUsageSummary providerId={provider.id} enabled={provider.loggedIn} />

      {provider.loggedIn && <EnabledModelsSection providerId={provider.id} controller={enabledModels} />}
    </div>
  );
}

// ── API Key detail ────────────────────────────────────────────────────────────

export function ApiKeyDetail({ provider, onRefresh, enabledModels }: {
  provider: ApiKeyProvider; onRefresh: () => void; enabledModels: EnabledModelsController;
}) {
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const { locale, t } = useI18n();
  const isZh = locale.startsWith("zh");
  const disconnectConfirm = useInlineConfirm({ disabled: removing });
  const resetDisconnectConfirm = disconnectConfirm.reset;

  // Reset state when provider changes
  useEffect(() => {
    setApiKey("");
    setError(null);
    setSavedOk(false);
  }, [provider.id]);

  useEffect(() => {
    resetDisconnectConfirm();
  }, [provider.id, provider.configured, resetDisconnectConfirm]);

  const handleSave = useCallback(async () => {
    if (!apiKey.trim()) return;
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() }),
      });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) {
        setError(d.error ?? `HTTP ${res.status}`);
      } else {
        setApiKey("");
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 2000);
        onRefresh();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }, [apiKey, provider.id, onRefresh]);

  const handleRemove = useCallback(async () => {
    setRemoving(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) setError(d.error ?? `HTTP ${res.status}`);
      else onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setRemoving(false);
    }
  }, [provider.id, onRefresh]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <ProviderIcon id={provider.id} size={18} />
            <SectionTitle>{provider.displayName}</SectionTitle>
            <span style={{ fontSize: 10, color: "var(--text-dim)", padding: "1px 6px", borderRadius: 999, border: "1px solid var(--ow-border, var(--border))", lineHeight: 1.4, flexShrink: 0 }}>
              API Key
            </span>
          </div>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: provider.configured ? "#4ade80" : "var(--border)", display: "inline-block" }} />
            <span style={{ fontSize: 11, color: provider.configured ? "#4ade80" : "var(--text-dim)" }}>
               {provider.configured ? t("i18n.configured") : t("i18n.notConfigured")}
            </span>
          </div>
          {provider.configured && (() => {
            const confirmKey = `apikey:${provider.id}`;
            const isConfirming = disconnectConfirm.isConfirming(confirmKey);
            return (
              <ConfigButton
                variant="danger"
                size="small"
                data-inline-confirm-id={confirmKey}
                className={isConfirming || removing ? "is-confirming" : undefined}
                onClick={() => disconnectConfirm.armOrConfirm(confirmKey, () => { void handleRemove(); })}
                disabled={removing}
              >
                {removing ? t("i18n.removing") : isConfirming ? t("i18n.confirmDisconnect") : t("i18n.disconnect")}
              </ConfigButton>
            );
          })()}
        </ConfigDetailActions>
      </ConfigDetailHeader>

      {!provider.configured && (
        <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
          {isZh
            ? `输入您的 ${provider.displayName} API Key 以启用 ${provider.modelCount} 个模型。`
            : `Enter your ${provider.displayName} API key to enable ${provider.modelCount} model${provider.modelCount !== 1 ? "s" : ""}.`}
        </p>
      )}

      <div style={{ display: "flex", gap: 6 }}>
        <SecretTextInput
          value={apiKey}
          onChange={setApiKey}
          onKeyDown={(e) => { if (e.key === "Enter" && apiKey.trim()) handleSave(); }}
          placeholder={provider.configured ? (isZh ? "输入新密钥以替换…" : "Enter new key to replace…") : "sk-…"}
          style={{ flex: 1 }}
          autoComplete="off"
          spellCheck={false}
          mono
        />
        <button
          onClick={handleSave}
          disabled={saving || !apiKey.trim() || savedOk}
          style={{
            minHeight: 30,
            padding: "0 12px",
            background: savedOk ? "#16a34a" : apiKey.trim() ? "var(--accent)" : "var(--bg-panel)",
            border: "none", borderRadius: 9,
            color: savedOk ? "#fff" : apiKey.trim() ? "var(--accent-contrast)" : "var(--text-dim)",
            cursor: (saving || !apiKey.trim() || savedOk) ? "not-allowed" : "pointer",
            fontSize: 12, fontWeight: 600, flexShrink: 0,
            display: "flex", alignItems: "center", gap: 5,
          }}
        >
          {savedOk && (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          )}
           {savedOk ? t("i18n.saved") : saving ? t("i18n.saving") : t("i18n.save")}
        </button>
      </div>

      {error && <p style={{ margin: 0, fontSize: 12, color: "#f87171" }}>{error}</p>}

      <ProviderUsageSummary providerId={provider.id} enabled={provider.configured} />

      {provider.configured && <EnabledModelsSection providerId={provider.id} controller={enabledModels} />}
    </div>
  );
}
