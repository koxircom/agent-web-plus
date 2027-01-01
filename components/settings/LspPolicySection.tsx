"use client";

import { useCallback, useEffect, useState } from "react";
import { readCachedSettingsJson, writeCachedSettingsJson } from "@/lib/settings-tab-prefetch";
import { ConfigButton, ConfigSwitch } from "../SettingsUi";
import { SettingsGroup } from "../SettingsGroup";
import type {
  EffectiveLspDecision,
  LspAutoPolicyStore,
  LspWorkspaceOverride,
} from "@/lib/lsp-auto-policy";
import type {
  LspToolchainInstallTarget,
  LspToolchainStatus,
} from "@/lib/lsp-toolchain";

interface LspPolicyResponse {
  policy: LspAutoPolicyStore;
  evaluation: EffectiveLspDecision | null;
  agentSettingsHookMode: "agent_end" | "edit_write" | "disabled";
  toolchain?: LspToolchainStatus;
}

const OVERRIDE_LABELS: Array<{ value: LspWorkspaceOverride; label: string }> = [
  { value: "auto", label: "智能判断" },
  { value: "force_enable", label: "强制开启" },
  { value: "force_disable", label: "强制关闭" },
];

const CATEGORY_LABELS: Record<string, string> = {
  odoo_without_odools: "Odoo 项目（无 odoo-ls，已降级仅保留 Ruff）",
  odoo_with_odools: "Odoo 工程（已配 odoo-ls）",
  docs_or_ops: "文档 / Wiki / 运维配置目录",
  umbrella_workspace: "顶层工作区父目录",
  typed_code_project: "强类型代码工程",
  unknown_empty: "未识别代码标识目录",
};

function isLspPolicyResponse(value: unknown): value is LspPolicyResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LspPolicyResponse>;
  return Boolean(candidate.policy && typeof candidate.policy === "object" && !Array.isArray(candidate.policy));
}

export function LspPolicySection({ cwd }: { cwd: string | null }) {
  const cacheUrl = `/api/lsp-policy${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`;
  const [data, setData] = useState<LspPolicyResponse | null>(() => {
    const hit = readCachedSettingsJson<unknown>(cacheUrl);
    return isLspPolicyResponse(hit) ? hit : null;
  });
  const [busy, setBusy] = useState(false);
  const [installingTarget, setInstallingTarget] = useState<LspToolchainInstallTarget | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (forceRefresh = false) => {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (cwd) params.set("cwd", cwd);
      if (forceRefresh) params.set("refresh", "1");
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`/api/lsp-policy${qs}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`读取 LSP 策略失败 (HTTP ${res.status})`);
      const json: unknown = await res.json().catch(() => null);
      if (!isLspPolicyResponse(json)) return;
      writeCachedSettingsJson(cacheUrl, json);
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [cacheUrl, cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  const postAction = useCallback(async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    if (payload.action === "install_toolchain") {
      setInstallingTarget((payload.target as LspToolchainInstallTarget) || "recommended");
    }
    try {
      const res = await fetch("/api/lsp-policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(cwd ? { cwd } : {}), ...payload }),
      });
      const json = (await res.json().catch(() => null)) as (Partial<LspPolicyResponse> & { error?: string }) | null;
      if (!res.ok || !isLspPolicyResponse(json)) {
        throw new Error(json?.error || "保存 LSP 策略失败");
      }
      writeCachedSettingsJson(cacheUrl, json);
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setInstallingTarget(null);
    }
  }, [cwd]);

  const learnedList = Object.values(data?.policy?.learnedBlocks ?? {});
  const evalInfo = data?.evaluation ?? null;
  const toolchain = data?.toolchain ?? null;
  const ruffInstalled = Boolean(toolchain?.items.find((item) => item.id === "ruff")?.installed);
  const allToolsReady = Boolean(toolchain && toolchain.readyCount === toolchain.totalCount);
  const isOdooRuffActive = Boolean(
    evalInfo
    && !evalInfo.allowed
    && evalInfo.classification.category === "odoo_without_odools"
    && ruffInstalled
    && evalInfo.override !== "force_disable",
  );

  const evalBadgeOn = Boolean(evalInfo?.allowed || isOdooRuffActive);
  const evalBadgeText = evalInfo
    ? (evalInfo.source === "policy_bypassed"
      ? (evalInfo.allowed ? "手动模式已启用" : "手动已停用")
      : evalInfo.allowed
        ? "允许开启"
        : isOdooRuffActive
          ? "Ruff 静态检查已启用"
          : "已自动关闭")
    : "";

  return (
    <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="lsp-policy">
      <div className="settings-card-header">
        <h3 className="settings-card-title">LSP 智能启停与错误自学习</h3>
        <p className="settings-general-description">
          自动跳过 Odoo（无 odoo-ls）、文档目录与顶层工作区，并在出现频繁误报/超时/崩溃后自动学习关闭对应服务器。
        </p>
      </div>
      <div className="settings-card-body">
        <div className="settings-row is-switch-row">
          <div className="settings-row-info">
            <span className="settings-row-label">启用场景自适应与自学习熔断</span>
            <div className="settings-row-description">开启后按工程类型和误报情况自适应启停；关闭则回退为下方 settings.json 手动触发模式</div>
          </div>
          <div className="settings-row-control">
            <ConfigSwitch
              checked={data?.policy ? data.policy.enabled !== false : true}
              loading={!data && !error}
              disabled={busy || !data?.policy}
              label="启用场景自适应与自学习熔断"
              onChange={(enabled) => void postAction({ action: "set_global_enabled", enabled })}
            />
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">全局触发时机（settings.json）</span>
            <div className="settings-row-description">推荐使用 agent_end，避免每次局部编辑重复触发全量检查</div>
          </div>
          <div className="settings-row-control">
            <div className="lsp-policy-btn-group">
              {(["agent_end", "edit_write", "disabled"] as const).map((mode) => (
                <ConfigButton
                  key={mode}
                  size="small"
                  variant={data?.agentSettingsHookMode === mode ? "primary" : "secondary"}
                  disabled={busy || !data?.policy}
                  onClick={() => void postAction({ action: "set_hook_mode", hookMode: mode })}
                >
                  {mode === "agent_end" ? "回复收尾 (推荐)" : mode === "edit_write" ? "每次编辑后" : "全局关闭"}
                </ConfigButton>
              ))}
            </div>
          </div>
        </div>

        {toolchain && (
          <div className="lsp-policy-toolchain-card" data-lsp-toolchain-ready={`${toolchain.readyCount}/${toolchain.totalCount}`}>
            <div className="lsp-policy-toolchain-head">
              <div>
                <div className="lsp-policy-eval-title">
                  持久化检查引擎（{toolchain.readyCount}/{toolchain.totalCount} 已就绪）
                </div>
                <div className="lsp-policy-eval-path">
                  持久化目录：{toolchain.agentBinDir}
                  {toolchain.extensionPresent
                    ? (toolchain.extensionSynced ? " · 扩展桥接已同步" : " · 扩展桥接可同步")
                    : ""}
                </div>
              </div>
              <div className="lsp-policy-btn-group">
                {toolchain.extensionPresent && !toolchain.extensionSynced && (
                  <ConfigButton
                    size="small"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void postAction({ action: "sync_extension" })}
                  >
                    同步扩展补丁
                  </ConfigButton>
                )}
                <ConfigButton
                  size="small"
                  variant={allToolsReady ? "secondary" : "primary"}
                  disabled={busy}
                  onClick={() => void postAction({ action: "install_toolchain", target: "recommended" })}
                >
                  {installingTarget === "recommended"
                    ? "正在安装…"
                    : allToolsReady
                      ? "重新校验 / 更新"
                      : "一键补齐推荐工具"}
                </ConfigButton>
              </div>
            </div>

            <div className="lsp-policy-toolchain-list">
              {toolchain.items.map((item) => (
                <div key={item.id} className="lsp-policy-toolchain-item">
                  <div className="lsp-policy-toolchain-meta">
                    <div className="lsp-policy-toolchain-title-row">
                      <strong>{item.label}</strong>
                      <span className={`lsp-policy-badge ${item.installed ? "is-on" : "is-off"}`}>
                        {item.installed ? `v${item.version}` : "未安装"}
                      </span>
                    </div>
                    <p>{item.description}</p>
                  </div>
                  <div className="lsp-policy-toolchain-actions">
                    <ConfigButton
                      size="small"
                      variant="secondary"
                      disabled={busy || !item.installSupported}
                      onClick={() => void postAction({ action: "install_toolchain", target: item.id })}
                    >
                      {installingTarget === item.id ? "安装中…" : item.installed ? "重装" : "安装"}
                    </ConfigButton>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {evalInfo?.classification && (
          <div className="lsp-policy-eval-card" data-lsp-policy-category={evalInfo.classification.category}>
            <div className="lsp-policy-eval-head">
              <div>
                <div className="lsp-policy-eval-title">
                  当前工作区：{CATEGORY_LABELS[evalInfo.classification.category] || evalInfo.classification.category}
                </div>
                <div className="lsp-policy-eval-path">{evalInfo.classification.cwd}</div>
              </div>
              <span className={`lsp-policy-badge ${evalBadgeOn ? "is-on" : "is-off"}`}>
                {evalBadgeText}
              </span>
            </div>
            <p className="lsp-policy-eval-reason">
              {evalInfo.reason}
              {evalInfo.autoRecovered ? "（已检测到环境变化或冷却到期，自动恢复重试）" : ""}
            </p>
            <div className="lsp-policy-override-row">
              <span className="lsp-policy-override-label">当前项目策略：</span>
              <div className="lsp-policy-btn-group">
                {OVERRIDE_LABELS.map((item) => (
                  <ConfigButton
                    key={item.value}
                    size="small"
                    variant={evalInfo.override === item.value ? "primary" : "secondary"}
                    disabled={busy}
                    onClick={() => void postAction({ action: "set_workspace_override", mode: item.value })}
                  >
                    {item.label}
                  </ConfigButton>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="lsp-policy-learned-wrap">
          <div className="lsp-policy-learned-head">
            <span>错误自学习自动关闭记录 ({learnedList.length})</span>
            {learnedList.length > 0 && (
              <ConfigButton size="small" disabled={busy} onClick={() => void postAction({ action: "clear_all_learned" })}>
                清空全部记录
              </ConfigButton>
            )}
          </div>
          {learnedList.length === 0 ? (
            <div className="lsp-policy-learned-empty">暂无自学习熔断记录；当某项目连续报错、崩溃或高误报时会自动加入此处。</div>
          ) : (
            <div className="lsp-policy-learned-list">
              {learnedList.map((block) => (
                <div key={block.key} className="lsp-policy-learned-item">
                  <div className="lsp-policy-learned-meta">
                    <strong>{block.serverId}</strong>
                    <span className="lsp-policy-learned-root">{block.workspaceRoot}</span>
                    <p>{block.reason}</p>
                  </div>
                  <ConfigButton
                    size="small"
                    disabled={busy}
                    onClick={() => void postAction({ action: "clear_learned_block", key: block.key })}
                  >
                    重新允许
                  </ConfigButton>
                </div>
              ))}
            </div>
          )}
        </div>

        {error && <p role="alert" className="settings-general-error">{error}</p>}
      </div>
    </SettingsGroup>
  );
}
