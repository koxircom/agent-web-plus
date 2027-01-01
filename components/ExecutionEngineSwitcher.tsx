"use client";

import { useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useRuntimeVersionSync } from "@/lib/runtime-version-sync";
import { EngineBrandLockup, EngineMarkIcon, type EngineBrandKind } from "./EngineMarkIcon";
import { ModelSelector, type ModelSelectorOption } from "./ModelSelector";

type Engine = "pi" | "codex" | "acp";

const resolveEngineKind = (id?: string): EngineBrandKind =>
  id === "codex" ? "codex" : id === "acp" ? "acp" : "pi";

const renderAgentMenuOption = (label: string, id?: string) => (
  <EngineBrandLockup kind={resolveEngineKind(id)} label={label} />
);

const renderAgentTriggerLogo = (_label: string, id?: string) => {
  const kind = resolveEngineKind(id);
  return (
    <span className="agent-engine-trigger-slot">
      <EngineMarkIcon kind={kind} size={kind === "pi" ? 17 : 20} className="agent-engine-trigger-mark" />
    </span>
  );
};

const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION;

/** The shell owns engine/navigation state; this control owns only its pending UI. */
export function ExecutionEngineSwitcher({
  engine,
  connected,
  codexEnabled,
  acpEnabled = true,
  version = APP_VERSION,
  initialServerVersion = null,
  actions,
  onChange,
  onAfterSelect,
}: {
  engine: Engine;
  connected: boolean;
  codexEnabled: boolean;
  acpEnabled?: boolean;
  version?: string;
  initialServerVersion?: string | null;
  actions?: ReactNode;
  onChange?: (engine: Engine) => Promise<void>;
  onAfterSelect?: () => void;
}) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const [pending, setPending] = useState(false);
  const switchingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const { serverVersion, mismatch: versionMismatch } = useRuntimeVersionSync(version, initialServerVersion);
  const options: ModelSelectorOption[] = [
    { provider: "agent", modelId: "pi", name: "Pi Agent" },
    { provider: "agent", modelId: "codex", name: "Codex", disabled: !codexEnabled },
    { provider: "agent", modelId: "acp", name: "Antigravity", disabled: !acpEnabled },
  ];

  const selectedLabel = engine === "pi" ? "Pi Agent" : engine === "codex" ? "Codex" : "Antigravity";

  return <div className="pi-native-engine-switcher min-w-0" data-pi-native-engine-switcher="true">
    <ModelSelector
      ariaLabel="切换 Agent"
      title={isEn ? (pending ? "Switching Agent…" : `${selectedLabel} · Switch Agent`) : (pending ? "正在切换 Agent…" : `${selectedLabel} · 切换 Agent`)}
      options={options}
      value={{ provider: "agent", modelId: engine }}
      selectedLabel={selectedLabel}
      disabled={pending || !onChange}
      placement="down"
      showIcon={false}
      showChevron
      compactMenu
      panelMinWidth={154}
      renderLabel={renderAgentTriggerLogo}
      renderOptionLabel={renderAgentMenuOption}
      onAfterSelect={() => {
        if (!switchingRef.current) onAfterSelect?.();
      }}
      onChange={async (_provider, modelId) => {
        if (modelId !== "pi" && modelId !== "codex" && modelId !== "acp") return;
        setError(null);
        setPending(true);
        switchingRef.current = true;
        let ok = false;
        try {
          await onChange?.(modelId as Engine);
          ok = true;
        }
        catch (cause) { setError(cause instanceof Error ? cause.message : "切换失败，请重试"); }
        finally {
          switchingRef.current = false;
          setPending(false);
          if (ok) onAfterSelect?.();
        }
      }}
    />
    {actions}
    <div role="status" aria-live="polite" className="pi-native-engine-status" title={error || (isEn ? (connected ? (versionMismatch ? `Server v${serverVersion}, page v${version}; reload to update` : version ? `Agent Web Plus v${version} (connected, task status synced)` : "Connected, task status synced") : "Task status pending; check execution engine connection. Chat history and drafts are preserved and will not auto-resend") : (connected ? (versionMismatch ? `服务端版本 v${serverVersion}，当前页面版本 v${version}；刷新页面后加载当前版本` : version ? `Agent Web Plus v${version}（网页服务已连接，任务状态自动同步）` : "网页服务已连接，任务状态自动同步") : "尚未取得有效任务状态，请检查执行引擎连接；聊天记录和草稿会保留，不会自动重发"))}>
      <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: "50%", background: connected ? "#22c55e" : "#eab308", flexShrink: 0 }} />
      <span>{isEn ? (error ? "Switch failed" : (pending ? "Switching…" : connected ? "Connected" : "Status pending")) : (error ? "切换失败" : (pending ? "正在切换…" : connected ? "已连接" : "状态待确认"))}</span>
      {connected && !error && !pending && version ? (
        <span className="pi-enh-header-version" data-version={version}>
          {versionMismatch ? (isEn ? `· Server v${serverVersion} (Page v${version})` : `· 服务 v${serverVersion}（页面 v${version}）`) : `· v${version}`}
        </span>
      ) : null}
    </div>
  </div>;
}
