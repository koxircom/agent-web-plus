"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  readCachedSettingsJson,
  writeCachedSettingsJson,
} from "@/lib/settings-tab-prefetch";
import { AcpExecutionEngineSection } from "./AcpExecutionEngineSection";
import { CodexNativeExecutionEngineSection } from "./CodexNativeExecutionEngineSection";
import { listenForStackedDialogEscape } from "@/lib/stacked-dialog";

type ExecutionEngine = "pi" | "codex" | "acp";

interface ExecutionEngineSettingsState {
  defaultEngine: ExecutionEngine;
}

interface EngineRuntimeSummary {
  enabled: boolean;
  installed: boolean;
  authenticated: boolean;
  version: string | null;
}

const INITIAL_SETTINGS: ExecutionEngineSettingsState = {
  defaultEngine: "pi",
};

function getErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object" && "error" in data && typeof data.error === "string" && data.error) {
    return data.error;
  }
  return fallback;
}

function parseSettings(value: unknown): ExecutionEngineSettingsState {
  if (!value || typeof value !== "object") throw new Error("设置服务返回的数据格式无效。");
  const data = value as { defaultEngine?: unknown };
  if (data.defaultEngine !== "pi" && data.defaultEngine !== "codex" && data.defaultEngine !== "acp") {
    throw new Error("设置服务返回的数据格式无效。");
  }
  return { defaultEngine: data.defaultEngine };
}

type CachedEngineSummaryPayload = {
  settings?: { enabled?: boolean };
  status?: { installed?: boolean; authenticated?: boolean; version?: string | null };
};

export function ExecutionEngineSettings() {
  const [initialCachedSettings] = useState(() => {
    const hit = readCachedSettingsJson<unknown>("/api/execution-engines");
    if (!hit) return null;
    try {
      return parseSettings(hit);
    } catch {
      return null;
    }
  });
  const [settings, setSettings] = useState<ExecutionEngineSettingsState>(() => initialCachedSettings ?? INITIAL_SETTINGS);
  const [loaded, setLoaded] = useState(() => Boolean(initialCachedSettings));
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);
  const [inspectEngine, setInspectEngine] = useState<ExecutionEngine | null>(null);
  const engineDropdownRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(false);

  const [codexNativeSummary, setCodexNativeSummary] = useState<EngineRuntimeSummary>(() => {
    const hit = readCachedSettingsJson<CachedEngineSummaryPayload>("/api/execution-engines/codex-native");
    return {
      enabled: hit?.settings?.enabled ?? true,
      installed: Boolean(hit?.status?.installed),
      authenticated: Boolean(hit?.status?.authenticated),
      version: hit?.status?.version ?? null,
    };
  });
  const [acpSummary, setAcpSummary] = useState<EngineRuntimeSummary>(() => {
    const hit = readCachedSettingsJson<CachedEngineSummaryPayload>("/api/execution-engines/acp");
    return {
      enabled: hit?.settings?.enabled ?? true,
      installed: Boolean(hit?.status?.installed),
      authenticated: Boolean(hit?.status?.authenticated),
      version: hit?.status?.version ?? null,
    };
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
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
        writeCachedSettingsJson("/api/execution-engines", data);
        setSettings(data);
        setLoaded(true);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setLoadingError(error instanceof Error ? error.message : "读取执行引擎设置失败。");
      });

    void fetch("/api/execution-engines/codex-native", { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: { enabled?: boolean }; status?: { installed?: boolean; authenticated?: boolean; version?: string | null } } | null) => {
        if (!data || !mountedRef.current || controller.signal.aborted) return;
        writeCachedSettingsJson("/api/execution-engines/codex-native", data);
        setCodexNativeSummary({
          enabled: data.settings?.enabled ?? true,
          installed: Boolean(data.status?.installed),
          authenticated: Boolean(data.status?.authenticated),
          version: data.status?.version ?? null,
        });
      })
      .catch(() => {});

    void fetch("/api/execution-engines/acp", { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: { enabled?: boolean }; status?: { installed?: boolean; authenticated?: boolean; version?: string | null } } | null) => {
        if (!data || !mountedRef.current || controller.signal.aborted) return;
        writeCachedSettingsJson("/api/execution-engines/acp", data);
        setAcpSummary({
          enabled: data.settings?.enabled ?? true,
          installed: Boolean(data.status?.installed),
          authenticated: Boolean(data.status?.authenticated),
          version: data.status?.version ?? null,
        });
      })
      .catch(() => {});

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!engineMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (engineDropdownRef.current && !engineDropdownRef.current.contains(event.target as Node)) {
        setEngineMenuOpen(false);
      }
    };
    const stopEscape = listenForStackedDialogEscape(document, () => setEngineMenuOpen(false));
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      stopEscape();
    };
  }, [engineMenuOpen]);

  const saveDefaultEngine = useCallback(async (nextEngine: ExecutionEngine, autoSavedLabel: string) => {
    if (!mountedRef.current) return;
    const prev = settings;
    setSettings({ defaultEngine: nextEngine });
    setSaveError(null);
    setSaveNotice(null);
    setSaving(true);
    try {
      const response = await fetch("/api/execution-engines", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultEngine: nextEngine }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(getErrorMessage(data, `保存执行引擎设置失败（HTTP ${response.status}）。`));
      const saved = parseSettings(data);
      writeCachedSettingsJson("/api/execution-engines", saved);
      if (mountedRef.current) {
        setSettings(saved);
        setSaveNotice(autoSavedLabel);
      }
      window.dispatchEvent(new CustomEvent("pi-web:execution-engine-changed", {
        detail: {
          engine: saved.defaultEngine,
          cwd: null,
          codexEnabled: codexNativeSummary.enabled,
          connectionId: null,
        },
      }));
    } catch (error) {
      if (mountedRef.current) {
        setSettings(prev);
        setSaveError(error instanceof Error ? error.message : "保存执行引擎设置失败。");
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [settings, codexNativeSummary.enabled]);

  const activeConfigEngine: ExecutionEngine = inspectEngine ?? settings.defaultEngine;

  const engineCatalog: Array<{
    id: ExecutionEngine;
    name: string;
    description: string;
    statusText: string;
    statusOk: boolean;
  }> = [
    {
      id: "pi",
      name: "Pi Agent",
      description: "内置轻量原生引擎，工具、Skills、规则与 MCP 共享底座",
      statusText: "内置原生",
      statusOk: true,
    },
    {
      id: "codex",
      name: "Codex",
      description: "内置官方 Codex CLI (app-server)，免桥接直连，共享工作区/SSH/Skills/记忆",
      statusText: !codexNativeSummary.enabled
        ? "已停用（选中后开启）"
        : codexNativeSummary.authenticated
          ? `已就绪${codexNativeSummary.version ? ` · v${codexNativeSummary.version}` : ""}`
          : codexNativeSummary.installed
            ? `未登录${codexNativeSummary.version ? ` · v${codexNativeSummary.version}` : ""}`
            : "CLI 未安装",
      statusOk: codexNativeSummary.enabled && codexNativeSummary.authenticated,
    },
    {
      id: "acp",
      name: "Antigravity",
      description: "内置官方 Antigravity CLI (agy)，免桥接直连，共享工作区/SSH/Skills/记忆",
      statusText: !acpSummary.enabled
        ? "已停用（选中后开启）"
        : acpSummary.authenticated
          ? `已认证${acpSummary.version ? ` · v${acpSummary.version}` : ""}`
          : acpSummary.installed
            ? `未认证${acpSummary.version ? ` · v${acpSummary.version}` : ""}`
            : "CLI 未安装",
      statusOk: acpSummary.enabled && acpSummary.authenticated,
    },
  ];
  const currentEngineMeta = engineCatalog.find((item) => item.id === settings.defaultEngine) ?? engineCatalog[0];
  const displayEngineMeta = engineCatalog.find((item) => item.id === activeConfigEngine) ?? currentEngineMeta;

  return (
    <section className="settings-general settings-general-section" aria-labelledby="execution-engine-title">
      <h2 id="execution-engine-title" style={{ margin: "0 0 6px", fontSize: 16 }}>执行引擎</h2>
      <p style={{ margin: "0 0 16px", color: "var(--text-muted)", fontSize: 13, lineHeight: 1.55 }}>
        Pi Agent、内置 Codex 与 Antigravity 均运行在当前容器内，共享同一工作区、SSH、Skills、规则与记忆；切换默认引擎不会中断后台运行中的任务。
      </p>

      {loadingError && <div role="alert" style={{ marginBottom: 12, color: "var(--settings-danger, #dc2626)" }}>{loadingError}</div>}

      <div
        data-pi-element="execution-engine-hero-card"
        style={{
          padding: "16px 18px",
          marginBottom: 18,
          borderRadius: 12,
          border: "1px solid color-mix(in srgb, var(--border) 68%, var(--accent, var(--text)) 24%)",
          background: "color-mix(in srgb, var(--bg-panel) 92%, var(--text) 3%)",
          boxShadow: "0 4px 18px rgba(0, 0, 0, 0.14)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text)" }}>默认执行引擎</div>
            <div style={{ fontSize: 11.5, color: "var(--text-dim)", marginTop: 2 }}>
              点击下方下拉卡片切换首选默认引擎，切换后自动保存生效
            </div>
          </div>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "3px 9px",
              borderRadius: 999,
              fontSize: 11.5,
              fontWeight: 500,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              color: "var(--text-muted)",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: currentEngineMeta.statusOk ? "#22c55e" : "#f59e0b",
              }}
            />
            <span>当前默认：{currentEngineMeta.name}</span>
          </span>
        </div>

        <div ref={engineDropdownRef} style={{ position: "relative" }}>
          <button
            type="button"
            aria-label="默认执行引擎"
            aria-haspopup="listbox"
            aria-expanded={engineMenuOpen}
            disabled={!loaded || saving}
            onClick={() => setEngineMenuOpen((prev) => !prev)}
            style={{
              width: "100%",
              minHeight: 46,
              padding: "8px 12px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              borderRadius: 9,
              border: `1px solid ${engineMenuOpen ? "var(--accent, var(--border))" : "var(--border)"}`,
              background: "var(--bg)",
              color: "var(--text)",
              cursor: !loaded || saving ? "wait" : "pointer",
              textAlign: "left",
              transition: "border-color 140ms ease, background-color 140ms ease",
            }}
          >
            <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text)" }}>{displayEngineMeta.name}</span>
                <span
                  style={{
                    fontSize: 11,
                    color: displayEngineMeta.statusOk ? "#22c55e" : "var(--text-dim)",
                    fontWeight: 500,
                  }}
                >
                  · {displayEngineMeta.statusText}
                </span>
              </span>
              <span style={{ fontSize: 11.5, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {displayEngineMeta.description}
              </span>
            </span>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{
                flexShrink: 0,
                color: "var(--text-dim)",
                transform: engineMenuOpen ? "rotate(180deg)" : "none",
                transition: "transform 160ms ease",
              }}
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {engineMenuOpen && (
            <div
              role="listbox"
              aria-label="选择默认执行引擎"
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                right: 0,
                zIndex: 50,
                padding: 4,
                borderRadius: 10,
                border: "1px solid var(--ow-menu-border, var(--border))",
                background: "var(--ow-menu-bg, var(--bg))",
                boxShadow: "0 12px 28px rgba(0, 0, 0, 0.34)",
              }}
            >
              {engineCatalog.map((opt) => {
                const selected = opt.id === activeConfigEngine;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      setEngineMenuOpen(false);
                      setInspectEngine(null);
                      if (opt.id === settings.defaultEngine) return;
                      void saveDefaultEngine(
                        opt.id,
                        opt.id === "codex"
                          ? "默认执行引擎已切换为内置 Codex（已自动保存）"
                          : opt.id === "acp"
                            ? "默认执行引擎已切换为 Antigravity（已自动保存）"
                            : "默认执行引擎已切换为 Pi Agent（已自动保存）",
                      );
                    }}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "9px 10px",
                      border: "none",
                      borderRadius: 7,
                      background: selected ? "var(--ow-menu-selected, var(--bg-hover))" : "transparent",
                      color: "var(--text)",
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                    onMouseEnter={(e) => {
                      if (!selected) e.currentTarget.style.background = "var(--bg-hover)";
                    }}
                    onMouseLeave={(e) => {
                      if (!selected) e.currentTarget.style.background = "transparent";
                    }}
                  >
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: 13, fontWeight: 600 }}>{opt.name}</span>
                      <span style={{ display: "block", fontSize: 11.5, color: "var(--text-dim)", marginTop: 1 }}>{opt.description}</span>
                    </span>
                    <span style={{ flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 11, color: opt.statusOk ? "#22c55e" : "var(--text-dim)", whiteSpace: "nowrap" }}>
                        {opt.statusText}
                      </span>
                      <span style={{ width: 14, flexShrink: 0, textAlign: "center", color: "var(--accent, var(--text))" }} aria-hidden="true">
                        {selected ? "✓" : ""}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {saveError && <div role="alert" style={{ marginTop: 10, color: "var(--settings-danger, #dc2626)", fontSize: 12.5 }}>{saveError}</div>}
        {saveNotice && !saveError && <div role="status" style={{ marginTop: 10, color: "var(--settings-success, #15803d)", fontSize: 12.5 }}>{saveNotice}</div>}
      </div>

      {activeConfigEngine === "pi" && (
        <div
          data-pi-element="execution-engine-pi-card"
          style={{
            border: "1px solid var(--border)",
            borderRadius: 12,
            background: "var(--bg-panel)",
            padding: "16px 18px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>Pi Agent · 内置原生引擎</div>
            <span style={{ fontSize: 11.5, color: "#22c55e", fontWeight: 500 }}>随容器内置就绪</span>
          </div>
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.6, color: "var(--text-muted)" }}>
            直接运行在当前容器内，无需额外安装或远程连接；模型接入、Skills、Sub-agents 与 MCP 请在左侧对应菜单直接配置，并自动共享给内置 Codex 与 Antigravity。
          </p>
        </div>
      )}

      {activeConfigEngine === "codex" && (
        <div
          data-pi-element="execution-engine-codex-card"
          style={{
            border: "1px solid var(--border)",
            borderRadius: 12,
            background: "var(--bg-panel)",
            padding: "16px 18px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>内置 Codex CLI 与认证</div>
            <span style={{ fontSize: 11.5, fontWeight: 500, color: codexNativeSummary.authenticated ? "#22c55e" : "var(--text-dim)" }}>
              {!codexNativeSummary.enabled
                ? "已停用"
                : codexNativeSummary.authenticated
                  ? `已就绪${codexNativeSummary.version ? ` · v${codexNativeSummary.version}` : ""}`
                  : codexNativeSummary.installed
                    ? `未登录${codexNativeSummary.version ? ` · v${codexNativeSummary.version}` : ""}`
                    : "未安装 CLI"}
            </span>
          </div>
          <CodexNativeExecutionEngineSection embedded onStatusChange={setCodexNativeSummary} />
        </div>
      )}

      {activeConfigEngine === "acp" && (
        <div
          data-pi-element="execution-engine-acp-card"
          style={{
            border: "1px solid var(--border)",
            borderRadius: 12,
            background: "var(--bg-panel)",
            padding: "16px 18px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>Antigravity CLI 与官方认证</div>
            <span style={{ fontSize: 11.5, fontWeight: 500, color: acpSummary.authenticated ? "#22c55e" : "var(--text-dim)" }}>
              {!acpSummary.enabled ? "已停用" : acpSummary.authenticated ? `已认证${acpSummary.version ? ` · v${acpSummary.version}` : ""}` : `未认证${acpSummary.version ? ` · v${acpSummary.version}` : ""}`}
            </span>
          </div>
          <AcpExecutionEngineSection embedded onStatusChange={setAcpSummary} />
        </div>
      )}
    </section>
  );
}
