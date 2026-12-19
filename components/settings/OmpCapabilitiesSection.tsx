"use client";

import { useCallback, useEffect, useState } from "react";
import { ConfigButton, ConfigSwitch } from "@/components/SettingsUi";
import { SettingsGroup } from "@/components/SettingsGroup";
import type {
  OmpFeaturesPatchInput,
  RedactedOmpFeaturesConfig,
  RetryFallbackOn,
  RetryFallbackRevertPolicy,
  TtsrInterruptMode,
  WatchdogEngine,
  WatchdogReviewMode,
} from "@/lib/omp-features-config";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function isRedactedOmpFeaturesConfig(value: unknown): value is RedactedOmpFeaturesConfig {
  if (!isPlainObject(value)) return false;
  if (
    !isPlainObject(value.magicKeywords)
    || !isPlainObject(value.gitSplitCommit)
    || !isPlainObject(value.resilience)
    || !isPlainObject(value.hashlineEdit)
    || !isPlainObject(value.subagentSchema)
    || !isPlainObject(value.ttsr)
    || !isPlainObject(value.watchdog)
    || !isPlainObject(value.stagedEdits)
    || !isPlainObject(value.virtualUris)
  ) {
    return false;
  }
  return (
    isPlainObject(value.resilience.fallbackChains)
    && isPlainObject(value.resilience.credentialPools)
    && Array.isArray(value.ttsr.customRules)
  );
}

export function OmpCapabilitiesSection() {
  const [config, setConfig] = useState<RedactedOmpFeaturesConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Advanced editors state
  const [chainsText, setChainsText] = useState("{}");
  const [chainsError, setChainsError] = useState<string | null>(null);
  const [poolProvider, setPoolProvider] = useState("openai");
  const [poolLabel, setPoolLabel] = useState("");
  const [poolApiKey, setPoolApiKey] = useState("");
  const [ruleName, setRuleName] = useState("");
  const [rulePattern, setRulePattern] = useState("");
  const [ruleReminder, setRuleReminder] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/omp-features")
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { config?: unknown; error?: string } | null;
        if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
        if (!isRedactedOmpFeaturesConfig(data?.config)) return;
        const nextConfig = data.config;
        if (!cancelled) {
          setConfig(nextConfig);
          setChainsText(JSON.stringify(nextConfig.resilience.fallbackChains, null, 2));
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const patchConfig = useCallback(async (key: string, patch: OmpFeaturesPatchInput) => {
    setSavingKey(key);
    setError(null);
    try {
      const res = await fetch("/api/omp-features", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => null)) as { config?: unknown; error?: string } | null;
      if (!res.ok || !isRedactedOmpFeaturesConfig(data?.config)) {
        throw new Error(data?.error ?? `HTTP ${res.status}`);
      }
      setConfig(data.config);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingKey(null);
    }
  }, []);

  if (loading || !config) {
    return (
      <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="omp-capabilities">
        <div className="settings-card-header">
          <h3 className="settings-card-title">智能内核与增强能力</h3>
        </div>
        <div className="settings-row-description">{error ?? "正在加载增强能力配置…"}</div>
      </SettingsGroup>
    );
  }

  const toPoolPatchMap = (
    pools: typeof config.resilience.credentialPools,
  ): Record<string, Array<{ id: string; label?: string; apiKey?: string; enabled: boolean }>> => {
    const out: Record<string, Array<{ id: string; label?: string; apiKey?: string; enabled: boolean }>> = {};
    for (const [k, list] of Object.entries(pools)) {
      out[k] = list.map((e) => ({ id: e.id, label: e.label, enabled: e.enabled }));
    }
    return out;
  };

  const addCredentialToPool = async () => {
    const provider = poolProvider.trim();
    const apiKey = poolApiKey.trim();
    if (!provider || !apiKey) return;
    const poolMap = toPoolPatchMap(config.resilience.credentialPools);
    const existing = poolMap[provider] ?? [];
    await patchConfig("pool-add", {
      resilience: {
        credentialPools: {
          ...poolMap,
          [provider]: [
            ...existing,
            { id: `key-${Date.now()}`, ...(poolLabel.trim() ? { label: poolLabel.trim() } : {}), apiKey, enabled: true },
          ],
        },
      },
    });
    setPoolApiKey("");
    setPoolLabel("");
  };

  const removeCredentialFromPool = async (provider: string, id: string) => {
    const poolMap = toPoolPatchMap(config.resilience.credentialPools);
    const filtered = (poolMap[provider] ?? []).filter((e) => e.id !== id);
    await patchConfig("pool-del", {
      resilience: {
        credentialPools: {
          ...poolMap,
          [provider]: filtered,
        },
      },
    });
  };

  const saveFallbackChains = async () => {
    setChainsError(null);
    try {
      const parsed = JSON.parse(chainsText) as Record<string, string[]>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("格式必须为 JSON 对象");
      }
      await patchConfig("fallback-chains", { resilience: { fallbackChains: parsed } });
    } catch (err) {
      setChainsError(err instanceof Error ? err.message : String(err));
    }
  };

  const addCustomTtsrRule = async () => {
    if (!ruleName.trim() || !rulePattern || !ruleReminder.trim()) return;
    const nextRule = {
      id: `custom-${Date.now()}`,
      name: ruleName.trim(),
      pattern: rulePattern,
      reminder: ruleReminder.trim(),
      enabled: true,
    };
    await patchConfig("ttsr-add", {
      ttsr: {
        customRules: [...config.ttsr.customRules, nextRule],
      },
    });
    setRuleName("");
    setRulePattern("");
    setRuleReminder("");
  };

  return (
    <SettingsGroup divided={false} className="settings-general-section settings-card" data-settings-area="omp-capabilities">
      <div className="settings-card-header">
        <h3 className="settings-card-title">智能内核与增强能力</h3>
      </div>
      {error && <div className="settings-error-inline" style={{ marginBottom: 8 }}>{error}</div>}

      <div className="settings-list">
        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">语境魔法词变速</span>
            <div className="settings-row-description">输入独立词 ultrathink / chillax / orchestrate 自动切换当轮推理深度。</div>
          </div>
          <ConfigSwitch
            checked={config.magicKeywords.enabled}
            disabled={savingKey === "magicKeywords"}
            label="语境魔法词变速"
            onChange={(checked) => void patchConfig("magicKeywords", { magicKeywords: { enabled: checked } })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">Git 智能原子拆单</span>
            <div className="settings-row-description">在顶栏 Git 交付面板提供依赖拓扑拆单与 lockfile 自动归位。</div>
          </div>
          <ConfigSwitch
            checked={config.gitSplitCommit.enabled}
            disabled={savingKey === "gitSplitCommit"}
            label="Git 智能原子拆单"
            onChange={(checked) => void patchConfig("gitSplitCommit", { gitSplitCommit: { enabled: checked } })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">多 Key 轮转与跨模型降级</span>
            <div className="settings-row-description">429/限流时优先同池轮转 Key（保 Prompt Cache），耗尽后切 Fallback 模型。</div>
          </div>
          <ConfigSwitch
            checked={config.resilience.credentialPoolEnabled && config.resilience.fallbackEnabled}
            disabled={savingKey === "resilience-toggle"}
            label="多 Key 轮转与跨模型降级"
            onChange={(checked) => void patchConfig("resilience-toggle", {
              resilience: { credentialPoolEnabled: checked, fallbackEnabled: checked },
            })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">Hashline 乐观锁行哈希编辑</span>
            <div className="settings-row-description">读取附带 [PATH#TAG] 与行哈希校验，并发修改直接拒接补丁。</div>
          </div>
          <ConfigSwitch
            checked={config.hashlineEdit.enabled}
            disabled={savingKey === "hashlineEdit"}
            label="Hashline 乐观锁行哈希编辑"
            onChange={(checked) => void patchConfig("hashlineEdit", { hashlineEdit: { enabled: checked } })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">子代理强类型 Schema 校验</span>
            <div className="settings-row-description">支持为 Agent 与 Swarm 节点指定 JSON Schema / JTD 输出契约。</div>
          </div>
          <ConfigSwitch
            checked={config.subagentSchema.enabled}
            disabled={savingKey === "subagentSchema"}
            label="子代理强类型 Schema 校验"
            onChange={(checked) => void patchConfig("subagentSchema", { subagentSchema: { enabled: checked } })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">TTSR 流式规则中断纠偏</span>
            <div className="settings-row-description">流式输出/工具参数匹配企业禁用规则时中断并纠偏（单会话触发一次）。</div>
          </div>
          <ConfigSwitch
            checked={config.ttsr.enabled}
            disabled={savingKey === "ttsr"}
            label="TTSR 流式规则中断纠偏"
            onChange={(checked) => void patchConfig("ttsr", { ttsr: { enabled: checked } })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">Watchdog 双引擎旁路监督</span>
            <div className="settings-row-description">只读审视增量改动，发现偏差或风险时注入精简纠偏提示（支持 Pi / Codex）。</div>
          </div>
          <ConfigSwitch
            checked={config.watchdog.enabled}
            disabled={savingKey === "watchdog"}
            label="Watchdog 双引擎旁路监督"
            onChange={(checked) => void patchConfig("watchdog", { watchdog: { enabled: checked } })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">暂存 Diff 确认后落盘</span>
            <div className="settings-row-description">编辑/写入文件前先渲染预览卡片，点击确认才原子写入磁盘。</div>
          </div>
          <ConfigSwitch
            checked={config.stagedEdits.enabled}
            disabled={savingKey === "stagedEdits"}
            label="暂存 Diff 确认后落盘"
            onChange={(checked) => void patchConfig("stagedEdits", { stagedEdits: { enabled: checked } })}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">虚拟 URI 协议（conflict:// 与 agent://）</span>
            <div className="settings-row-description">复用 read/write 工具直接查看、消解合并冲突或读取子代理结构化产物。</div>
          </div>
          <ConfigSwitch
            checked={config.virtualUris.enabled}
            disabled={savingKey === "virtualUris"}
            label="虚拟 URI 协议"
            onChange={(checked) => void patchConfig("virtualUris", { virtualUris: { enabled: checked } })}
          />
        </div>
      </div>

      <details style={{ marginTop: 12 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, opacity: 0.85 }}>
          高级策略配置（Fallback 链 · Key 池 · TTSR 规则 · Watchdog 引擎）
        </summary>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>Fallback 触发条件</span>
              <select
                className="settings-select"
                value={config.resilience.fallbackOn}
                onChange={(e) => void patchConfig("fallbackOn", {
                  resilience: { fallbackOn: e.target.value as RetryFallbackOn },
                })}
              >
                <option value="any">全部可恢复异常 (any)</option>
                <option value="usage-limit">仅限流/配额耗尽</option>
                <option value="except-usage-limit">除限流外其他异常</option>
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>主模型回切策略</span>
              <select
                className="settings-select"
                value={config.resilience.fallbackRevertPolicy}
                onChange={(e) => void patchConfig("revertPolicy", {
                  resilience: { fallbackRevertPolicy: e.target.value as RetryFallbackRevertPolicy },
                })}
              >
                <option value="cooldown-expiry">冷却期满自动回切</option>
                <option value="never">保持降级模型</option>
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>Watchdog 审视引擎</span>
              <select
                className="settings-select"
                value={config.watchdog.engine}
                onChange={(e) => void patchConfig("wdEngine", {
                  watchdog: { engine: e.target.value as WatchdogEngine },
                })}
              >
                <option value="pi">Pi 异构模型只读互审</option>
                <option value="codex">Codex 跨引擎只读互审</option>
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>Watchdog 触发时机</span>
              <select
                className="settings-select"
                value={config.watchdog.reviewMode}
                onChange={(e) => void patchConfig("wdMode", {
                  watchdog: { reviewMode: e.target.value as WatchdogReviewMode },
                })}
              >
                <option value="turn">每轮工具交互后</option>
                <option value="agent-end">仅最终答复后</option>
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>TTSR 中断模式</span>
              <select
                className="settings-select"
                value={config.ttsr.interruptMode}
                onChange={(e) => void patchConfig("ttsrMode", {
                  ttsr: { interruptMode: e.target.value as TtsrInterruptMode },
                })}
              >
                <option value="always">流式输出与工具即时中断</option>
                <option value="tool-only">仅在工具调用前拦截</option>
                <option value="never">仅记录不中断</option>
              </select>
            </label>
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>跨模型 Fallback 链（JSON：provider/model → 备用列表）</div>
            <textarea
              className="settings-input"
              rows={3}
              value={chainsText}
              onChange={(e) => setChainsText(e.target.value)}
              placeholder='{"default": ["deepseek/deepseek-chat", "openai/*"]}'
              style={{ width: "100%", fontFamily: "monospace", fontSize: 11 }}
            />
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
              <ConfigButton variant="secondary" size="small" onClick={() => void saveFallbackChains()}>
                保存 Fallback 链
              </ConfigButton>
              {chainsError && <span style={{ color: "#f87171", fontSize: 11 }}>{chainsError}</span>}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>多 API Key 凭据池</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
              <input
                className="settings-input"
                placeholder="Provider ID (如 openai / deepseek)"
                value={poolProvider}
                onChange={(e) => setPoolProvider(e.target.value)}
                style={{ width: 160, fontSize: 12 }}
              />
              <input
                className="settings-input"
                placeholder="备注标签 (可选)"
                value={poolLabel}
                onChange={(e) => setPoolLabel(e.target.value)}
                style={{ width: 120, fontSize: 12 }}
              />
              <input
                className="settings-input"
                type="password"
                placeholder="API Key"
                value={poolApiKey}
                onChange={(e) => setPoolApiKey(e.target.value)}
                style={{ flex: 1, minWidth: 160, fontSize: 12 }}
              />
              <ConfigButton variant="secondary" size="small" onClick={() => void addCredentialToPool()}>
                添加 Key
              </ConfigButton>
            </div>
            {Object.entries(config.resilience.credentialPools).map(([prov, items]) => (
              <div key={prov} style={{ fontSize: 11, opacity: 0.9, marginTop: 4 }}>
                <strong>{prov}</strong>: {items.map((item) => (
                  <span key={item.id} style={{ display: "inline-flex", alignItems: "center", gap: 4, marginRight: 8 }}>
                    <code>{item.label ? `${item.label}:` : ""}{item.keyPreview}</code>
                    <button
                      type="button"
                      onClick={() => void removeCredentialFromPool(prov, item.id)}
                      style={{ cursor: "pointer", opacity: 0.7 }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ))}
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>自定义 TTSR 禁用正则</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <input
                className="settings-input"
                placeholder="规则名称"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                style={{ width: 140, fontSize: 12 }}
              />
              <input
                className="settings-input"
                placeholder="正则表达式"
                value={rulePattern}
                onChange={(e) => setRulePattern(e.target.value)}
                style={{ width: 180, fontSize: 12, fontFamily: "monospace" }}
              />
              <input
                className="settings-input"
                placeholder="触发纠偏提醒内容"
                value={ruleReminder}
                onChange={(e) => setRuleReminder(e.target.value)}
                style={{ flex: 1, minWidth: 160, fontSize: 12 }}
              />
              <ConfigButton variant="secondary" size="small" onClick={() => void addCustomTtsrRule()}>
                新增规则
              </ConfigButton>
            </div>
          </div>
        </div>
      </details>
    </SettingsGroup>
  );
}
