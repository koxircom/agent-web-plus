"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ModelSelector, type ModelSelectorOption } from "./ModelSelector";

type Engine = "pi" | "codex";

const renderAgentName = (label: string, id?: string) => <span className={`agent-engine-label agent-engine-label-${id === "codex" ? "codex" : "pi"}`}>{label}</span>;

const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION;

/** The shell owns engine/navigation state; this control owns only its pending UI. */
export function ExecutionEngineSwitcher({ engine, connected, codexEnabled, version = APP_VERSION, initialServerVersion = null, actions, onChange }: {
  engine: Engine;
  connected: boolean;
  codexEnabled: boolean;
  version?: string;
  initialServerVersion?: string | null;
  actions?: ReactNode;
  onChange?: (engine: Engine) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverVersion, setServerVersion] = useState<string | null>(initialServerVersion);
  useEffect(() => {
    let controller: AbortController | undefined;
    let active = true;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      controller?.abort();
      const current = controller = new AbortController();
      void fetch("/api/runtime-version", { cache: "no-store", signal: current.signal })
        .then((response) => response.ok ? response.json() : null)
        .then((result) => {
          if (active && !current.signal.aborted && typeof result?.version === "string") setServerVersion(result.version);
        })
        .catch(() => {});
    };
    if (!initialServerVersion) refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const versionMismatch = Boolean(version && serverVersion && version !== serverVersion);
  const options: ModelSelectorOption[] = [
    { provider: "agent", modelId: "pi", name: "Pi Agent" },
    { provider: "agent", modelId: "codex", name: "Codex", disabled: !codexEnabled },
  ];

  return <div className="pi-native-engine-switcher min-w-0" data-pi-native-engine-switcher="true">
    <ModelSelector
      ariaLabel="切换 Agent"
      title={pending ? "正在切换 Agent…" : "切换 Agent"}
      options={options}
      value={{ provider: "agent", modelId: engine }}
      selectedLabel={engine === "pi" ? "Pi Agent" : "Codex"}
      disabled={pending || !onChange}
      placement="down"
      showIcon={false}
      showChevron
      renderLabel={renderAgentName}
      onChange={async (_provider, modelId) => {
        if (modelId !== "pi" && modelId !== "codex") return;
        setError(null);
        setPending(true);
        try { await onChange?.(modelId as Engine); }
        catch (cause) { setError(cause instanceof Error ? cause.message : "切换失败，请重试"); }
        finally { setPending(false); }
      }}
    />
    {actions}
    <div role="status" aria-live="polite" className="pi-native-engine-status" title={error || (connected ? (versionMismatch ? `服务端版本 v${serverVersion}，当前页面版本 v${version}；刷新页面后加载当前版本` : version ? `Agent Web Plus v${version}（网页服务已连接，任务状态自动同步）` : "网页服务已连接，任务状态自动同步") : "尚未取得有效任务状态，请检查执行引擎连接；聊天记录和草稿会保留，不会自动重发")}>
      <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: "50%", background: connected ? "#22c55e" : "#eab308", flexShrink: 0 }} />
      <span>{error ? "切换失败" : (pending ? "正在切换…" : connected ? "已连接" : "状态待确认")}</span>
      {connected && !error && !pending && version ? (
        <span className="pi-enh-header-version" data-version={version}>
          {versionMismatch ? `· 服务 v${serverVersion}（页面 v${version}）` : `· v${version}`}
        </span>
      ) : null}
    </div>
  </div>;
}
