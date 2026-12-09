"use client";

import type { CodexCompatibilityReport } from "@/lib/execution-engines/codex-compatibility";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ConfigButton, ConfigField, ConfigSwitch } from "./SettingsUi";
import { CodexUpgradeControl } from "./CodexUpgradeControl";

type ExecutionEngine = "pi" | "codex";

interface ExecutionEngineSettingsState {
  defaultEngine: ExecutionEngine;
  codex: { enabled: boolean; url: string; username: string; hasPassword: boolean };
}

interface ExecutionEngineCheckResult {
  connected: boolean;
  compatibility?: CodexCompatibilityReport;
  projects: Array<{ key: string; name: string; cwd: string }>;
  error?: string;
}

interface PublicCodexConnection {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  username: string;
  hasPassword: boolean;
}

interface PublicCodexConnectionRegistry {
  schemaVersion: 1;
  revision: number;
  selectedConnectionId: string | null;
  connections: PublicCodexConnection[];
  retiredConnectionIds: string[];
}

interface ConnectionSnapshot {
  registry: PublicCodexConnectionRegistry;
  legacySettingsPresent: boolean;
  migrationRequired: boolean;
}

const INITIAL_SETTINGS: ExecutionEngineSettingsState = {
  defaultEngine: "pi",
  codex: { enabled: false, url: "", username: "", hasPassword: false },
};

const INPUT_STYLE: CSSProperties = {
  width: "100%",
  minHeight: 36,
  padding: "7px 9px",
  color: "var(--text)",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 6,
};

function getErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object" && "error" in data && typeof data.error === "string" && data.error) {
    return data.error;
  }
  return fallback;
}

function parseSettings(value: unknown): ExecutionEngineSettingsState {
  if (!value || typeof value !== "object") throw new Error("设置服务返回的数据格式无效。");
  const data = value as Partial<ExecutionEngineSettingsState>;
  const codex = data.codex;
  if ((data.defaultEngine !== "pi" && data.defaultEngine !== "codex") || !codex || typeof codex !== "object") {
    throw new Error("设置服务返回的数据格式无效。");
  }
  return {
    defaultEngine: data.defaultEngine,
    codex: {
      enabled: Boolean(codex.enabled),
      url: typeof codex.url === "string" ? codex.url : "",
      username: typeof codex.username === "string" ? codex.username : "",
      hasPassword: Boolean(codex.hasPassword),
    },
  };
}

function parseConnectionSnapshot(value: unknown): ConnectionSnapshot {
  if (!value || typeof value !== "object") throw new Error("连接服务返回的数据格式无效。");
  const data = value as Partial<ConnectionSnapshot>;
  const registry = data.registry;
  if (
    !registry
    || registry.schemaVersion !== 1
    || !Number.isSafeInteger(registry.revision)
    || (registry.revision as number) < 0
    || !Array.isArray(registry.connections)
    || !Array.isArray(registry.retiredConnectionIds)
    || (registry.selectedConnectionId !== null && typeof registry.selectedConnectionId !== "string")
    || typeof data.legacySettingsPresent !== "boolean"
    || typeof data.migrationRequired !== "boolean"
  ) {
    throw new Error("连接服务返回的数据格式无效。");
  }

  const connections = registry.connections.map((value): PublicCodexConnection => {
    if (!value || typeof value !== "object") throw new Error("连接列表返回的数据格式无效。");
    const connection = value as Partial<PublicCodexConnection> & { password?: unknown };
    if (
      Object.hasOwn(connection, "password")
      || typeof connection.id !== "string"
      || typeof connection.name !== "string"
      || typeof connection.url !== "string"
      || typeof connection.enabled !== "boolean"
      || typeof connection.username !== "string"
      || typeof connection.hasPassword !== "boolean"
    ) {
      throw new Error("连接列表返回的数据格式无效。");
    }
    return {
      id: connection.id,
      name: connection.name,
      url: connection.url,
      enabled: connection.enabled,
      username: connection.username,
      hasPassword: connection.hasPassword,
    };
  });

  return {
    registry: {
      schemaVersion: 1,
      revision: registry.revision as number,
      selectedConnectionId: registry.selectedConnectionId as string | null,
      connections,
      retiredConnectionIds: registry.retiredConnectionIds.filter((id): id is string => typeof id === "string"),
    },
    legacySettingsPresent: data.legacySettingsPresent,
    migrationRequired: data.migrationRequired,
  };
}

export function ExecutionEngineSettings() {
  const [settings, setSettings] = useState(INITIAL_SETTINGS);
  const [savedLegacy, setSavedLegacy] = useState<{ url: string; username: string } | null>(null);
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<ExecutionEngineCheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const [connectionSnapshot, setConnectionSnapshot] = useState<ConnectionSnapshot | null>(null);
  const [connectionsLoading, setConnectionsLoading] = useState(false);
  const [connectionsReady, setConnectionsReady] = useState(false);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const [connectionsMessage, setConnectionsMessage] = useState<string | null>(null);
  const [connectionsPending, setConnectionsPending] = useState(false);
  const [connectionsBusy, setConnectionsBusy] = useState(false);
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(null);
  const [addingConnection, setAddingConnection] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [credentialUsername, setCredentialUsername] = useState("");
  const [credentialPassword, setCredentialPassword] = useState("");
  const [confirmPasswordClear, setConfirmPasswordClear] = useState(false);
  const [newConnection, setNewConnection] = useState({ name: "", url: "", username: "", password: "" });
  const [runtimeConnectionStatus, setRuntimeConnectionStatus] = useState<{ connectionId: string | null; state: "checking" | "connected" | "failed"; error?: string } | null>(null);

  const mountedRef = useRef(false);
  const checkGenerationRef = useRef(0);
  const checkControllerRef = useRef<AbortController | null>(null);
  const connectionsReadControllerRef = useRef<AbortController | null>(null);
  const connectionsMutationRef = useRef(false);

  useEffect(() => {
    const handleConnectionStatus = (event: Event) => {
      const detail = (event as CustomEvent<{ connectionId?: unknown; state?: unknown; error?: unknown }>).detail;
      if ((detail?.connectionId !== null && typeof detail?.connectionId !== "string")
        || (detail?.state !== "checking" && detail?.state !== "connected" && detail?.state !== "failed")) return;
      setRuntimeConnectionStatus({
        connectionId: detail.connectionId as string | null,
        state: detail.state,
        ...(typeof detail.error === "string" ? { error: detail.error } : {}),
      });
    };
    window.addEventListener("pi-web:codex-connection-status", handleConnectionStatus);
    return () => window.removeEventListener("pi-web:codex-connection-status", handleConnectionStatus);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      checkGenerationRef.current += 1;
      checkControllerRef.current?.abort();
      checkControllerRef.current = null;
      connectionsReadControllerRef.current?.abort();
      connectionsReadControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/execution-engines", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(getErrorMessage(data, `读取执行引擎设置失败（HTTP ${response.status}）。`));
        return parseSettings(data);
      })
      .then((data) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setSettings(data);
        setSavedLegacy({ url: data.codex.url, username: data.codex.username });
        setLoaded(true);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setLoadingError(error instanceof Error ? error.message : "读取执行引擎设置失败。");
      });
    return () => controller.abort();
  }, []);

  const readConnections = useCallback(async () => {
    if (!mountedRef.current) return;
    connectionsReadControllerRef.current?.abort();
    const controller = new AbortController();
    connectionsReadControllerRef.current = controller;
    setConnectionsLoading(true);
    setConnectionsError(null);
    try {
      const response = await fetch("/api/execution-engines/connections", {
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (response.status === 202 || (data && typeof data === "object" && "outcome" in data && data.outcome === "pending")) {
        if (mountedRef.current && !controller.signal.aborted) {
          setConnectionsPending(true);
          setConnectionsMessage("连接配置写入结果仍待确认。请重新读取状态后再继续；系统不会自动重发写入。");
        }
        return;
      }
      if (!response.ok) throw new Error(getErrorMessage(data, `读取连接列表失败（HTTP ${response.status}）。`));
      const snapshot = parseConnectionSnapshot(data);
      if (!mountedRef.current || controller.signal.aborted) return;
      setConnectionSnapshot(snapshot);
      setConnectionsReady(true);
      setConnectionsPending(false);
      setConnectionsMessage(null);
      setEditingConnectionId((current) => snapshot.registry.connections.some((connection) => connection.id === current)
        ? current
        : null);
    } catch (error) {
      if (!controller.signal.aborted && mountedRef.current) {
        setConnectionsError(error instanceof Error ? error.message : "读取连接列表失败。");
      }
    } finally {
      if (!controller.signal.aborted && mountedRef.current) setConnectionsLoading(false);
      if (connectionsReadControllerRef.current === controller) connectionsReadControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    void readConnections();
  }, [readConnections]);

  const checkSavedConfiguration = useCallback(async (connectionId?: string): Promise<ExecutionEngineCheckResult | null> => {
    if (!mountedRef.current) return null;
    checkControllerRef.current?.abort();
    const controller = new AbortController();
    checkControllerRef.current = controller;
    const generation = ++checkGenerationRef.current;
    setChecking(true);
    setCheckError(null);
    const isCurrent = () => mountedRef.current && generation === checkGenerationRef.current && !controller.signal.aborted;
    try {
      const query = connectionId && connectionId !== "legacy" ? `?connectionId=${encodeURIComponent(connectionId)}` : "";
      const response = await fetch(`/api/execution-engines/check${query}`, { method: "POST", cache: "no-store", signal: controller.signal });
      const data = await response.json().catch(() => null) as Partial<ExecutionEngineCheckResult> | null;
      if (!response.ok) {
        if (isCurrent()) {
          setCheckResult(null);
          setCheckError(`Codex 连接检测未通过：${getErrorMessage(data, `连接检测失败（HTTP ${response.status}）`)}`);
        }
        return null;
      }
      if (typeof data?.connected !== "boolean" || !Array.isArray(data.projects)) {
        if (isCurrent()) {
          setCheckResult(null);
          setCheckError("Codex 连接检测未通过：连接检测返回的数据格式无效。");
        }
        return null;
      }
      const result = data as ExecutionEngineCheckResult;
      if (isCurrent()) {
        setCheckResult(result);
        if (!result.connected) {
          setCheckError(`Codex 连接检测未通过：${result.error || "请确认项目自带的 Codex 执行端已在执行主机运行，并检查服务地址和认证信息。"}`);
        }
      }
      return isCurrent() ? result : null;
    } catch (error) {
      if (!controller.signal.aborted && isCurrent()) {
        setCheckResult(null);
        setCheckError(`Codex 连接检测未通过：${error instanceof Error ? error.message : "无法连接检测服务。"}`);
      }
      return null;
    } finally {
      if (isCurrent()) setChecking(false);
      if (checkControllerRef.current === controller) checkControllerRef.current = null;
    }
  }, []);

  const save = useCallback(async (options?: {
    overrideSettings?: typeof INITIAL_SETTINGS;
    rollbackOnError?: typeof INITIAL_SETTINGS;
    autoSavedLabel?: string;
  }) => {
    if (!mountedRef.current) return;
    const target = options?.overrideSettings ?? settings;
    setSaveError(null);
    setSaveNotice(null);
    setCheckError(null);
    if (target.defaultEngine === "codex" && !target.codex.enabled
      && !(connectionSnapshot?.registry.selectedConnectionId && connectionSnapshot.registry.selectedConnectionId !== "legacy")) {
      setSaveError("请先启用 Codex 或选择一个已启用的 Codex 连接，再将其设为默认执行引擎。");
      return;
    }
    if (target.defaultEngine === "codex" && (!connectionsReady || connectionsLoading || connectionsPending)) {
      setSaveError("请先读取并确认 Codex 连接选择，再切换默认执行引擎。");
      return;
    }

    setSaving(true);
    try {
      const codex: Record<string, unknown> = {
        enabled: target.codex.enabled,
        url: target.codex.url.trim(),
        username: target.codex.username,
        ...(password ? { password } : {}),
        ...(clearPassword ? { clearPassword: true } : {}),
      };
      const response = await fetch("/api/execution-engines", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultEngine: target.defaultEngine, codex }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(getErrorMessage(data, `保存执行引擎设置失败（HTTP ${response.status}）。`));

      const saved = parseSettings(data);
      if (mountedRef.current) {
        setSettings(saved);
        setSavedLegacy({ url: saved.codex.url, username: saved.codex.username });
        setPassword("");
        setClearPassword(false);
        setCheckResult(null);
        setSaveNotice(options?.autoSavedLabel ?? "执行引擎设置已保存。");
      }
      const activeConnectionId = connectionSnapshot?.registry.selectedConnectionId ?? undefined;
      const check = saved.defaultEngine === "codex" ? await checkSavedConfiguration(activeConnectionId) : null;
      const cwd = check?.connected && typeof check.projects[0]?.cwd === "string" ? check.projects[0].cwd : null;
      window.dispatchEvent(new CustomEvent("pi-web:execution-engine-changed", {
        detail: { engine: saved.defaultEngine, cwd, projects: check?.projects, codexEnabled: saved.codex.enabled || Boolean(activeConnectionId && activeConnectionId !== "legacy"), connectionId: activeConnectionId },
      }));
    } catch (error) {
      if (mountedRef.current) {
        if (options?.rollbackOnError) setSettings(options.rollbackOnError);
        setSaveError(error instanceof Error ? error.message : "保存执行引擎设置失败。");
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [settings, password, clearPassword, checkSavedConfiguration, connectionSnapshot, connectionsReady, connectionsLoading, connectionsPending]);

  const mutateConnections = useCallback(async (
    operation: string,
    fields: Record<string, unknown> = {},
    successMessage = "连接设置已保存。",
  ): Promise<PublicCodexConnectionRegistry | null> => {
    const current = connectionSnapshot;
    if (!mountedRef.current || !current || connectionsBusy || connectionsMutationRef.current || connectionsPending || connectionsLoading) return null;
    if (current.migrationRequired && operation !== "migrate-legacy") return null;

    connectionsMutationRef.current = true;
    setConnectionsBusy(true);
    setConnectionsError(null);
    setConnectionsMessage(null);
    try {
      const response = await fetch("/api/execution-engines/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation, expectedRevision: current.registry.revision, ...fields }),
      });
      const data = await response.json().catch(() => null) as { registry?: unknown; outcome?: unknown } | null;
      if (response.status === 202 || data?.outcome === "pending") {
        if (mountedRef.current) {
          setConnectionsPending(true);
          setConnectionsMessage("连接配置写入结果仍待确认。请手动重新读取状态后再继续；没有自动重发。");
        }
        return null;
      }
      if (!response.ok) {
        const message = getErrorMessage(data, `保存连接设置失败（HTTP ${response.status}）。`);
        if (mountedRef.current) {
          if (response.status === 409) setConnectionsReady(false);
          if (response.status >= 500 || response.status === 408 || response.status === 429) {
            setConnectionsPending(true);
            setConnectionsMessage("没有收到可确认的写入回执。请手动重新读取连接列表后再继续，不要重发刚才的操作。");
          }
          setConnectionsError(response.status === 409
            ? `${message} 请先重新读取连接列表，再决定是否重试。`
            : message);
        }
        return null;
      }
      const registry = parseConnectionSnapshot({
        registry: data?.registry,
        legacySettingsPresent: current.legacySettingsPresent,
        migrationRequired: operation === "migrate-legacy" ? false : current.migrationRequired,
      }).registry;
      if (mountedRef.current) {
        setConnectionSnapshot({
          ...current,
          registry,
          migrationRequired: operation === "migrate-legacy" ? false : current.migrationRequired,
        });
        setConnectionsReady(true);
        setConnectionsMessage(successMessage);
        setConnectionsPending(false);
      }
      const selectionChanged = registry.selectedConnectionId !== current.registry.selectedConnectionId;
      const selectedCredentialsChanged = (
        (operation === "update-credentials" || operation === "clear-password")
        && fields.id === registry.selectedConnectionId
      );
      if (selectionChanged || selectedCredentialsChanged) {
        checkControllerRef.current?.abort();
        checkControllerRef.current = null;
        checkGenerationRef.current += 1;
        if (mountedRef.current) {
          setChecking(false);
          setCheckResult(null);
          setCheckError(null);
        }
        window.dispatchEvent(new CustomEvent("pi-web:codex-connection-changed", {
          detail: { connectionId: registry.selectedConnectionId, legacyEnabled: settings.codex.enabled },
        }));
      }
      return registry;
    } catch (error) {
      if (mountedRef.current) {
        setConnectionsPending(true);
        setConnectionsError(error instanceof Error ? error.message : "保存连接设置失败。");
        setConnectionsMessage("没有收到可确认的写入回执。请手动重新读取连接列表后再继续，不要重发刚才的操作。");
      }
      return null;
    } finally {
      connectionsMutationRef.current = false;
      if (mountedRef.current) setConnectionsBusy(false);
    }
  }, [connectionSnapshot, connectionsBusy, connectionsLoading, connectionsPending, settings.codex.enabled]);

  const setCodexEnabled = (enabled: boolean) => {
    const prev = settings;
    const codex = { ...prev.codex, enabled };
    const nextSettings: typeof INITIAL_SETTINGS = !enabled && prev.defaultEngine === "codex"
      ? { defaultEngine: "pi", codex }
      : { ...prev, codex };
    setSettings(nextSettings);
    setSaveError(null);
    if (!enabled || nextSettings.codex.url.trim()) {
      void save({
        overrideSettings: nextSettings,
        rollbackOnError: prev,
        autoSavedLabel: enabled ? "默认 Codex 连接已启用（已自动保存）" : "默认 Codex 连接已停用（已自动保存）",
      });
    } else {
      setSaveNotice("请填写服务地址后保存");
    }
  };

  const selectedConnection = connectionSnapshot?.registry.connections.find((connection) => connection.id === editingConnectionId) ?? null;
  const enabledConnections = connectionSnapshot?.registry.connections.filter((connection) => connection.enabled) ?? [];
  const selectedDefaultConnection = enabledConnections.find((connection) => connection.id === connectionSnapshot?.registry.selectedConnectionId) ?? null;
  const connectionWritesDisabled = !connectionsReady
    || connectionsLoading
    || connectionsBusy
    || connectionsPending
    || Boolean(connectionSnapshot?.migrationRequired);
  const credentialsDirty = selectedConnection !== null
    && (credentialUsername !== selectedConnection.username || credentialPassword.length > 0);

  useEffect(() => {
    if (!selectedConnection) {
      setRenameValue("");
      setCredentialUsername("");
      setCredentialPassword("");
      setConfirmPasswordClear(false);
      return;
    }
    setRenameValue(selectedConnection.name);
    setCredentialUsername(selectedConnection.username);
    setCredentialPassword("");
    setConfirmPasswordClear(false);
  }, [selectedConnection?.id, connectionSnapshot?.registry.revision]);

  const hasUnsavedLegacyInputs = savedLegacy !== null && (
    settings.codex.url !== savedLegacy.url
    || settings.codex.username !== savedLegacy.username
    || password.length > 0
    || clearPassword
  );

  const inputStyle = (disabled: boolean): CSSProperties => ({ ...INPUT_STYLE, opacity: disabled ? 0.65 : 1 });

  return (
    <section className="settings-general settings-general-section" aria-labelledby="execution-engine-title">
      <h2 id="execution-engine-title" style={{ margin: "0 0 8px", fontSize: 16 }}>执行引擎</h2>
      <p style={{ margin: "0 0 18px", color: "var(--text-muted)", fontSize: 13, lineHeight: 1.6 }}>
        选择新会话默认使用的执行引擎。切换默认引擎不会停止正在运行的后台任务。
      </p>

      {loadingError && <div role="alert" style={{ marginBottom: 12, color: "var(--settings-danger, #dc2626)" }}>{loadingError}</div>}

      <ConfigField label="默认执行引擎" style={{ marginBottom: 18 }}>
        <select
          aria-label="默认执行引擎"
          value={settings.defaultEngine}
          disabled={!loaded || saving}
          onChange={(event) => {
            const nextEngine = event.target.value === "codex" ? "codex" : "pi";
            if (nextEngine === settings.defaultEngine) return;
            const prev = settings;
            const nextSettings: typeof INITIAL_SETTINGS = { ...prev, defaultEngine: nextEngine };
            setSettings(nextSettings);
            void save({
              overrideSettings: nextSettings,
              rollbackOnError: prev,
              autoSavedLabel: nextEngine === "codex"
                ? "默认执行引擎已切换为 Codex（已自动保存）"
                : "默认执行引擎已切换为 Pi Agent（已自动保存）",
            });
          }}
          style={{ width: "100%", maxWidth: 420, minHeight: 36, padding: "6px 9px", color: "var(--text)", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6 }}
        >
          <option value="pi">Pi Agent</option>
          <option value="codex" disabled={!settings.codex.enabled}>Codex</option>
        </select>
      </ConfigField>

      <ConfigField label="新会话默认 Codex 连接" style={{ marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "stretch", gap: 8, minWidth: 0 }}>
          <select
            aria-label="新会话默认 Codex 连接"
            aria-describedby="codex-selected-connection-status"
            value={selectedDefaultConnection?.id ?? ""}
            disabled={connectionWritesDisabled || checking || enabledConnections.length === 0}
            onChange={(event) => {
              const connection = enabledConnections.find((item) => item.id === event.target.value);
              if (!connection || connection.id === connectionSnapshot?.registry.selectedConnectionId) return;
              void mutateConnections("select", { id: connection.id }, `已将“${connection.name}”设为新会话默认 Codex 连接。`);
            }}
            style={{ flex: "1 1 auto", minWidth: 0, minHeight: 36, padding: "6px 9px", color: "var(--text)", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6 }}
          >
            <option value="" disabled>
              {connectionsLoading ? "正在读取连接…" : enabledConnections.length ? "请选择已启用的连接" : "暂无已启用连接"}
            </option>
            {enabledConnections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
          </select>
          <ConfigButton
            size="small"
            disabled={connectionsLoading || connectionsBusy}
            aria-label={connectionsPending ? "重新读取连接状态" : "刷新 Codex 连接列表"}
            onClick={() => void readConnections()}
          >
            {connectionsLoading ? "读取中…" : connectionsPending ? "重新读取" : "刷新"}
          </ConfigButton>
        </div>
        <div id="codex-selected-connection-status" role="status" style={{ marginTop: 6, color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5, overflowWrap: "anywhere" }}>
          {selectedDefaultConnection
            ? `当前默认：${selectedDefaultConnection.name} · ${runtimeConnectionStatus?.connectionId === selectedDefaultConnection.id
              ? runtimeConnectionStatus.state === "checking" ? "正在检查连接和工作区…"
                : runtimeConnectionStatus.state === "connected" ? "连接可用"
                  : `连接失败：${runtimeConnectionStatus.error || "请检查服务地址和认证设置"}`
              : "尚未检测"}`
            : connectionSnapshot?.registry.selectedConnectionId
              ? "当前连接状态异常；请刷新列表后再选择已启用的连接。"
              : "尚未选择连接；新建 Codex 会话将沿用旧版默认连接（如已启用）。"}
        </div>
        {connectionsError && <div role="alert" style={{ marginTop: 8, color: "var(--settings-danger, #dc2626)", fontSize: 13 }}>{connectionsError}</div>}
        {connectionsMessage && <div role="status" style={{ marginTop: 8, color: "var(--text-muted)", fontSize: 13 }}>{connectionsMessage}</div>}
        {connectionsPending && (
          <div role="alert" style={{ marginTop: 8, color: "#b45309", fontSize: 13, lineHeight: 1.5 }}>
            写入结果待确认。请刷新连接状态后再继续；系统不会自动重发操作。
          </div>
        )}
      </ConfigField>

      <details style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
        <summary style={{ cursor: "pointer", fontSize: 14, fontWeight: 600 }}>
          旧版连接配置 · {!loaded ? "读取中" : settings.codex.enabled ? "已启用" : "已停用"}
        </summary>
        <div style={{ paddingTop: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
            <strong style={{ fontSize: 14 }}>Codex 默认连接</strong>
            <ConfigSwitch
              checked={settings.codex.enabled}
              loading={saving}
              disabled={!loaded || saving}
              label="启用默认 Codex 连接"
              onChange={setCodexEnabled}
            />
          </div>
          <p style={{ margin: "0 0 14px", color: "var(--text-muted)", fontSize: 12, lineHeight: 1.6 }}>
            这是现有默认执行引擎使用的连接配置。用户名和密码保存在 Agent Web Plus 服务端；密码不会回显，密码留空会保留已保存值。
          </p>

          <div style={{ display: "grid", gap: 12, maxWidth: 560 }}>
            <ConfigField label="服务地址">
              <input
                type="url"
                aria-label="默认 Codex 服务地址"
                value={settings.codex.url}
                disabled={!loaded || saving}
                placeholder="https://codex-execution.example.com"
                onChange={(event) => setSettings((current) => ({ ...current, codex: { ...current.codex, url: event.target.value } }))}
                style={inputStyle(!loaded || saving)}
              />
            </ConfigField>
            <ConfigField label="用户名">
              <input
                type="text"
                aria-label="默认 Codex 用户名"
                autoComplete="username"
                value={settings.codex.username}
                disabled={!loaded || saving}
                onChange={(event) => setSettings((current) => ({ ...current, codex: { ...current.codex, username: event.target.value } }))}
                style={inputStyle(!loaded || saving)}
              />
            </ConfigField>
            <ConfigField label={settings.codex.hasPassword ? "新密码（已保存密码已隐藏）" : "密码"}>
              <input
                type="password"
                aria-label="默认 Codex 密码"
                autoComplete="new-password"
                value={password}
                disabled={!loaded || saving}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (event.target.value) setClearPassword(false);
                }}
                placeholder={settings.codex.hasPassword ? "留空以保留已保存密码" : "输入执行端认证密码"}
                style={inputStyle(!loaded || saving)}
              />
            </ConfigField>
            {settings.codex.hasPassword && (
              <label style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--text-muted)", fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={clearPassword}
                  disabled={!loaded || saving || Boolean(password)}
                  onChange={(event) => setClearPassword(event.target.checked)}
                />
                明确清除默认连接中已保存的密码
              </label>
            )}
          </div>
        </div>
      </details>

      {(saveError || checkError) && (
        <div role="alert" style={{ marginTop: 14, color: "var(--settings-danger, #dc2626)", fontSize: 13 }}>
          {saveError || checkError}
        </div>
      )}
      {saveNotice && !saveError && (
        <div role="status" data-pi-execution-engine-save-status="true" style={{ marginTop: 10, color: "var(--settings-success, #15803d)", fontSize: 12 }}>
          {saveNotice}
        </div>
      )}
      {checkResult?.connected && (
        <div role="status" style={{ marginTop: 14, color: "var(--text-muted)", fontSize: 13 }}>
          <div>Codex 连接已连接。</div>
          {checkResult.compatibility && <div data-codex-compatibility={checkResult.compatibility.status}
            style={{ marginTop: 6, color: checkResult.compatibility.status === "legacy" ? "var(--text)" : "var(--text-muted)" }}>
            {checkResult.compatibility.message}
          </div>}
          {checkResult.projects.length > 0 ? (
            <ul style={{ margin: "6px 0 0", paddingLeft: 20 }}>
              {checkResult.projects.map((project) => <li key={project.key}>{project.name} — <code>{project.cwd}</code></li>)}
            </ul>
          ) : <div>后端尚未提供可用项目。</div>}
        </div>
      )}

      {selectedDefaultConnection && (
        <CodexUpgradeControl variant="card" connectionId={selectedDefaultConnection.id} />
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 18 }}>
        {(hasUnsavedLegacyInputs || saving || Boolean(saveError)) && (
          <ConfigButton variant="primary" disabled={!loaded || saving || checking} onClick={() => void save()}>
            {saving ? "保存中…" : "保存默认执行引擎"}
          </ConfigButton>
        )}
        <ConfigButton
          disabled={!loaded || checking || (selectedDefaultConnection
            ? !connectionsReady || connectionsPending
            : !settings.codex.enabled || settings.defaultEngine !== "codex")}
          onClick={() => void checkSavedConfiguration(selectedDefaultConnection?.id)}
        >
          {checking ? "检测中…" : selectedDefaultConnection ? "检测所选 Codex 连接" : "检测默认 Codex 配置"}
        </ConfigButton>
      </div>

      <div style={{ borderTop: "1px solid var(--border)", marginTop: 24, paddingTop: 18 }}>
        <details>
          <summary style={{ cursor: "pointer", fontSize: 14, fontWeight: 600, padding: "4px 0" }}>
            管理已保存连接（{connectionSnapshot?.registry.connections.length ?? 0}）
          </summary>
          <div style={{ paddingTop: 12 }}>
            <p style={{ margin: "0 0 14px", color: "var(--text-muted)", fontSize: 12, lineHeight: 1.6 }}>
              选中的连接立即用于新建 Codex 会话和后续后端请求；已有会话仍按会话 ID 中的来源连接访问。未选择时保留旧版连接兼容。
            </p>

            {connectionSnapshot?.migrationRequired && (
              <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 12, marginBottom: 14 }}>
                <div style={{ fontSize: 13, lineHeight: 1.6, marginBottom: 10 }}>
                  检测到尚未迁移的旧版 Codex 单连接设置。先显式迁移后，才能管理连接；旧设置文件不会由此删除。
                </div>
                <ConfigButton
                  variant="primary"
                  disabled={!connectionsReady || connectionsLoading || connectionsBusy || connectionsPending}
                  onClick={() => void mutateConnections("migrate-legacy", {}, "旧版连接已迁移到兼容连接。")}
                >
                  {connectionsBusy ? "迁移中…" : "迁移旧版连接"}
                </ConfigButton>
              </div>
            )}

            {connectionSnapshot && !connectionSnapshot.migrationRequired && (
              <>
                <div style={{ marginBottom: 12, color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5 }}>
                  注册表版本：{connectionSnapshot.registry.revision}
                  {connectionSnapshot.legacySettingsPresent ? " · 保留有旧版默认设置" : " · 无旧版默认设置"}
                </div>

                {connectionSnapshot.registry.connections.length === 0 ? (
                  <div style={{ border: "1px dashed var(--border)", borderRadius: 8, padding: 12, color: "var(--text-muted)", fontSize: 13, marginBottom: 12 }}>
                    还没有保存的 Codex 连接。请添加一条连接后再从上方选择。
                  </div>
                ) : (
                  <div style={{ display: "grid", gap: 8, marginBottom: 14 }}>
                    {connectionSnapshot.registry.connections.map((connection) => {
                      const registrySelected = connection.id === connectionSnapshot.registry.selectedConnectionId;
                      const editing = connection.id === editingConnectionId;
                      return (
                        <article key={connection.id} style={{ border: `1px solid ${editing ? "var(--accent, var(--border))" : "var(--border)"}`, borderRadius: 8, padding: 10 }}>
                          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                            <div style={{ minWidth: 0, flex: "1 1 180px" }}>
                              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7, marginBottom: 4 }}>
                                <strong style={{ fontSize: 14, overflowWrap: "anywhere" }}>{connection.name}</strong>
                                <span style={{ fontSize: 11, color: connection.enabled ? "var(--settings-success, #15803d)" : "var(--text-muted)" }}>
                                  {connection.enabled ? "已启用" : "已停用 · 不可用于新会话"}
                                </span>
                                {registrySelected && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>新会话默认</span>}
                              </div>
                              <div style={{ fontSize: 12, color: "var(--text-muted)", overflowWrap: "anywhere" }}>{connection.url}</div>
                              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3 }}>
                                用户名：{connection.username || "未设置"} · 密码：{connection.hasPassword ? "已保存（不回显）" : "未设置"}
                              </div>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                              <ConfigSwitch
                                checked={connection.enabled}
                                disabled={connectionWritesDisabled}
                                label={`${connection.enabled ? "停用" : "启用"}连接 ${connection.name}`}
                                onChange={(enabled) => void mutateConnections("set-enabled", { id: connection.id, enabled }, enabled
                                  ? `连接“${connection.name}”已启用。`
                                  : `连接“${connection.name}”已停用；若原先选中，当前选择已清除。`)}
                              />
                              <ConfigButton
                                size="small"
                                disabled={connectionsLoading || connectionsBusy || connectionsPending}
                                aria-expanded={editing}
                                onClick={() => {
                                  setAddingConnection(false);
                                  setEditingConnectionId((current) => current === connection.id ? null : connection.id);
                                }}
                              >
                                {editing ? "收起编辑" : "编辑"}
                              </ConfigButton>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}

                {selectedConnection && !addingConnection && (
                  <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, marginBottom: 16 }}>
                    <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>编辑连接：{selectedConnection.name}</h4>
                    <div style={{ display: "grid", gap: 10, maxWidth: 560 }}>
                      <ConfigField label="连接名称">
                        <input aria-label="编辑连接名称" value={renameValue} disabled={connectionWritesDisabled} onChange={(event) => setRenameValue(event.target.value)} style={inputStyle(connectionWritesDisabled)} />
                      </ConfigField>
                      <ConfigField label="服务地址（创建新连接以更改地址）">
                        <input aria-label="编辑连接服务地址" value={selectedConnection.url} readOnly aria-readonly="true" style={inputStyle(true)} />
                      </ConfigField>
                      <ConfigField label="用户名">
                        <input
                          aria-label="编辑连接用户名"
                          value={credentialUsername}
                          autoComplete="username"
                          disabled={connectionWritesDisabled}
                          onChange={(event) => setCredentialUsername(event.target.value)}
                          style={inputStyle(connectionWritesDisabled)}
                        />
                      </ConfigField>
                      <ConfigField label={selectedConnection.hasPassword ? "新密码（已保存密码已隐藏）" : "密码"}>
                        <input
                          type="password"
                          aria-label="编辑连接密码"
                          value={credentialPassword}
                          autoComplete="new-password"
                          disabled={connectionWritesDisabled}
                          placeholder={selectedConnection.hasPassword ? "留空以保留已保存密码" : "输入执行端认证密码"}
                          onChange={(event) => setCredentialPassword(event.target.value)}
                          style={inputStyle(connectionWritesDisabled)}
                        />
                      </ConfigField>
                      <div style={{ color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5 }}>
                        密码不会回显；更新凭据时密码留空会保留已保存密码。如需清除，请单独勾选确认并使用清除按钮。
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        <ConfigButton
                          variant="primary"
                          disabled={connectionWritesDisabled || !renameValue.trim() || renameValue.trim() === selectedConnection.name}
                          onClick={() => void mutateConnections("rename", { id: selectedConnection.id, name: renameValue }, "连接名称已更新。")}
                        >
                          保存名称
                        </ConfigButton>
                        <ConfigButton
                          disabled={connectionWritesDisabled || !credentialsDirty}
                          onClick={() => void mutateConnections("update-credentials", {
                            id: selectedConnection.id,
                            credentials: {
                              username: credentialUsername,
                              ...(credentialPassword ? { password: credentialPassword } : {}),
                            },
                          }, "连接凭据已更新；未填写新密码时，原密码已保留。")}
                        >
                          保存凭据
                        </ConfigButton>
                      </div>
                      {selectedConnection.hasPassword && (
                        <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
                          <label style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--text-muted)", fontSize: 12, marginBottom: 8 }}>
                            <input
                              type="checkbox"
                              checked={confirmPasswordClear}
                              disabled={connectionWritesDisabled}
                              onChange={(event) => setConfirmPasswordClear(event.target.checked)}
                            />
                            我确认清除此连接已保存的密码
                          </label>
                          <ConfigButton
                            variant="danger"
                            disabled={connectionWritesDisabled || !confirmPasswordClear}
                            onClick={() => void mutateConnections("clear-password", { id: selectedConnection.id }, "已清除此连接的已保存密码。")}
                          >
                            清除已保存密码
                          </ConfigButton>
                        </div>
                      )}
                      <div>
                        <ConfigButton size="small" disabled={connectionsBusy} onClick={() => setEditingConnectionId(null)}>关闭编辑</ConfigButton>
                      </div>
                    </div>
                  </div>
                )}

                <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: 12 }}>
                  <ConfigButton
                    size="small"
                    disabled={!addingConnection && connectionWritesDisabled}
                    aria-expanded={addingConnection}
                    onClick={() => {
                      if (addingConnection) {
                        setAddingConnection(false);
                        setNewConnection({ name: "", url: "", username: "", password: "" });
                      } else {
                        setEditingConnectionId(null);
                        setAddingConnection(true);
                      }
                    }}
                  >
                    {addingConnection ? "取消添加" : "添加 Codex 连接"}
                  </ConfigButton>
                  {addingConnection && (
                    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, marginTop: 12 }}>
                      <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>新建 Codex 连接</h4>
                      <div style={{ display: "grid", gap: 10, maxWidth: 560 }}>
                        <ConfigField label="自定义名称">
                          <input
                            aria-label="新连接名称"
                            value={newConnection.name}
                            disabled={connectionWritesDisabled}
                            onChange={(event) => setNewConnection((current) => ({ ...current, name: event.target.value }))}
                            placeholder="例如：办公室执行端"
                            style={inputStyle(connectionWritesDisabled)}
                          />
                        </ConfigField>
                        <ConfigField label="服务地址">
                          <input
                            type="url"
                            aria-label="新连接服务地址"
                            value={newConnection.url}
                            disabled={connectionWritesDisabled}
                            onChange={(event) => setNewConnection((current) => ({ ...current, url: event.target.value }))}
                            placeholder="https://codex-execution.example.com"
                            style={inputStyle(connectionWritesDisabled)}
                          />
                        </ConfigField>
                        <ConfigField label="用户名">
                          <input
                            aria-label="新连接用户名"
                            value={newConnection.username}
                            autoComplete="username"
                            disabled={connectionWritesDisabled}
                            onChange={(event) => setNewConnection((current) => ({ ...current, username: event.target.value }))}
                            style={inputStyle(connectionWritesDisabled)}
                          />
                        </ConfigField>
                        <ConfigField label="密码（可留空）">
                          <input
                            type="password"
                            aria-label="新连接密码"
                            value={newConnection.password}
                            autoComplete="new-password"
                            disabled={connectionWritesDisabled}
                            onChange={(event) => setNewConnection((current) => ({ ...current, password: event.target.value }))}
                            placeholder="留空表示暂不设置密码"
                            style={inputStyle(connectionWritesDisabled)}
                          />
                        </ConfigField>
                        <div style={{ color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5 }}>
                          新连接将以启用状态保存。密码不会在页面中回显；留空会创建为未设置密码的连接。
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          <ConfigButton
                            variant="primary"
                            disabled={connectionWritesDisabled || !newConnection.name.trim() || !newConnection.url.trim()}
                            onClick={() => {
                              const previousIds = new Set(connectionSnapshot.registry.connections.map((connection) => connection.id));
                              void mutateConnections("create", {
                                connection: {
                                  name: newConnection.name,
                                  url: newConnection.url,
                                  enabled: true,
                                  username: newConnection.username,
                                  ...(newConnection.password ? { password: newConnection.password } : {}),
                                },
                              }, "新连接已创建。").then((registry) => {
                                if (!registry || !mountedRef.current) return;
                                const created = registry.connections.find((connection) => !previousIds.has(connection.id));
                                setNewConnection({ name: "", url: "", username: "", password: "" });
                                setAddingConnection(false);
                                if (created) setEditingConnectionId(created.id);
                              });
                            }}
                          >
                            {connectionsBusy ? "创建中…" : "创建连接"}
                          </ConfigButton>
                          <ConfigButton size="small" disabled={connectionsBusy} onClick={() => {
                            setAddingConnection(false);
                            setNewConnection({ name: "", url: "", username: "", password: "" });
                          }}>
                            取消
                          </ConfigButton>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </details>
      </div>
    </section>
  );
}
