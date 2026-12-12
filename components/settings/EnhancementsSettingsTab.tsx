"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { forceHardReloadApp } from "@/lib/native-app-maintenance";
import {
  createPluginRegistryController,
  ENHANCEMENT_MODULES,
  ENHANCEMENT_PLUGIN_SETTINGS,
  ENHANCEMENT_PLUGINS,
  ENHANCEMENT_SETTINGS_STORAGE_KEY,
  type EnhancementConfig,
  type EnhancementModuleEntry,
  type EnhancementPluginEntry,
  type PluginSettingDefinition,
} from "@/lib/enhancement-preferences-store";
import {
  commitSubagentDispatchRemoteState,
  syncSubagentDispatchRemoteState,
} from "@/lib/subagent-dispatch-state";
import { collectPreferenceSnapshotValues } from "@/lib/native-session-decorations";
import { settingsExtensionRegistry } from "@/lib/settings-extensions";
import { clearSessionCache } from "@/lib/native-api-cache";
import { syncManifestPinnedEntriesNative } from "@/lib/sidebar-decorations-store";
import { ConfigSwitch } from "../SettingsUi";
import styles from "./EnhancementsSettingsTab.module.css";

interface Props {
  cwd: string | null;
  sessionId: string | null;
}

interface SubagentProfile {
  name?: string;
  displayName?: string;
  scope?: string;
  description?: string;
  model?: string;
}

interface SubagentModelOption {
  provider?: string;
  id?: string;
  name?: string;
}

const SUBAGENT_DISPATCH_MODULE_ID = "subagent-dispatch";
const SUBAGENT_DISPATCH_CLIENT_ID = "subagent-dispatch";
const SUBAGENT_DISPATCH_PREF_KEY = "pi-enh-module-subagent-dispatch";
const SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY = "pi-enh-subagent-origin-session";
const SUBAGENT_DISPATCH_RESUME_TOKEN_KEY = "pi-enh-subagent-resume-token";
const CLIENT_ID_STORAGE_KEY = "pi-enh-decoration-client-id";
const ARCHIVED_PREFS_CACHE_KEY = "pi-enh-preferences-archived-v1";

const SETTING_OPTION_LABELS: Record<string, Record<string, string>> = {
  "session-pin-archive:retentionDays": {
    "7": "7 天",
    "30": "30 天",
    "60": "60 天",
    "90": "90 天",
    "180": "180 天",
    "0": "永久保留",
  },
  "session-pin-archive:autoRestoreOnPrompt": {
    "1": "自动唤醒",
    "0": "保持归档",
  },
  "mobile-enter-newline:deviceMode": {
    auto: "自动适配（桌面端回车发送，手机端回车换行）",
    desktop: "强制桌面端（回车发送，Shift+回车换行）",
    mobile: "强制手机端（回车换行，点击按钮发送）",
  },
};

const THINKING_LEVEL_OPTIONS = [
  { value: "", label: "不指定（跟随全局/默认）" },
  { value: "off", label: "关闭 (off)" },
  { value: "minimal", label: "极简 (minimal)" },
  { value: "low", label: "低 (low)" },
  { value: "medium", label: "中 (medium)" },
  { value: "high", label: "高 (high)" },
  { value: "xhigh", label: "极高 (xhigh)" },
];

function createSafeUuid(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    try {
      return globalThis.crypto.randomUUID();
    } catch {
      // Fallback for non-secure HTTP LAN contexts where randomUUID may be restricted.
    }
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getOrCreateClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && existing.trim()) return existing.trim();
    const generated = `web-${createSafeUuid().slice(0, 12)}`;
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return "web-default";
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function" &&
    typeof window !== "undefined" &&
    window.isSecureContext
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand copy.
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function playAttentionSoundPreview(): void {
  try {
    const win = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const AudioCtx = win.AudioContext ?? win.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);
      gain.gain.setValueAtTime(0.001, now + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.08 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.08 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.24);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Ignore audio errors on restricted devices.
  }
}

function dispatchPluginSideEffects(id: string, enabled: boolean): void {
  if (typeof window === "undefined") return;
  const dispatch = (name: string, detail?: unknown) => {
    try {
      window.dispatchEvent(detail !== undefined ? new CustomEvent(name, { detail }) : new Event(name));
    } catch {
      window.dispatchEvent(new Event(name));
    }
  };
  if (
    [
      "composer-modes",
      "model-thinking-memory",
      "composer-clean-placeholder",
      "turn-number-indicator",
      "turn-duration",
      "model-generation-speed",
      "turn-usage-total",
      "tool-card-layout-stability",
      "stop-fast-response",
      "ask-user-web-native",
    ].includes(id)
  ) {
    dispatch("pi-native-composer-preferences-change");
  }
  if (id === "model-thinking-memory") dispatch("pi:thinking-persistence-change", { enabled });
  if (id === "session-search-shortcut" || id === "session-search-project-folding") dispatch("pi:session-search-preferences-change");
  if (id === "compaction-auto-collapse") dispatch("pi:compaction-preferences-change");
  if (id === "composer-image-zoom") dispatch("pi:composer-image-zoom-preferences-change");
  if (id === "pi-agent-update-notice") dispatch("pi:agent-update-preferences-change");
  if (id === "obsidian-markdown-viewer") dispatch("pi:obsidian-markdown-viewer-preferences-change", { enabled });
  if (id === "excel-sheet-preview") dispatch("pi:excel-sheet-preview-preferences-change", { enabled });
  if (id === "local-path-launcher") dispatch("pi:local-path-preferences-change");
  if (id === "session-memory-cache") dispatch("pi:session-cache-change");
  if (id === "model-generation-speed") dispatch("pi:native-model-speed-change");
  if (id === "notification-center") dispatch("pi-native-notification-policy-change");
  if (id === "task-tool-auto-collapse") dispatch("pi-enh-process-collapse-change");
}

function getModuleStatusLabel(
  state: { state: string; active: number; selected: number; total: number } | null,
  mod: EnhancementModuleEntry,
): string {
  if (mod.alwaysOn) return "始终开启";
  if (mod.alwaysOff) return "已停用";
  if (!state) return "已关闭";
  if (state.state === "on") return `全部开启 ${state.active}/${state.total}`;
  if (state.state === "partial") return `部分开启 ${state.active}/${state.total}`;
  return state.selected > 0 ? `已关闭 · 保留 ${state.selected} 项` : "已关闭";
}

function SubagentModelOverridesCard({
  cwd,
  sessionId,
  disabled,
  onStatus,
}: {
  cwd: string | null;
  sessionId: string | null;
  disabled: boolean;
  onStatus: (text: string, isError?: boolean) => void;
}) {
  const [resolvedCwd, setResolvedCwd] = useState(cwd || "");
  const [profiles, setProfiles] = useState<SubagentProfile[]>([]);
  const [models, setModels] = useState<SubagentModelOption[]>([]);
  const [overrides, setOverrides] = useState<Record<string, { model?: string; thinking?: string }>>({});
  const [globalModel, setGlobalModel] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingProfiles, setSavingProfiles] = useState<Set<string>>(() => new Set());
  const [rowStatus, setRowStatus] = useState<Record<string, string>>({});
  const [errorText, setErrorText] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadData = useCallback(async () => {
    abortRef.current?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    abortRef.current = controller;
    setLoading(true);
    setErrorText(null);
    try {
      let targetCwd = cwd || "";
      if (!targetCwd && sessionId) {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?tree=summary&tail=1&deferThinking=1&deferMedia=1`, {
          cache: "no-store",
          signal: controller?.signal,
        });
        if (res.ok) {
          const sessionJson = (await res.json()) as { info?: { cwd?: string } };
          if (typeof sessionJson?.info?.cwd === "string") targetCwd = sessionJson.info.cwd.trim();
        }
      }
      setResolvedCwd(targetCwd);
      const settingsPromise = fetch("/api/subagents/settings", { cache: "no-store", signal: controller?.signal }).then((r) => r.json());
      const profilesPromise = targetCwd
        ? fetch(`/api/subagents/profiles?cwd=${encodeURIComponent(targetCwd)}`, { cache: "no-store", signal: controller?.signal }).then((r) => r.json())
        : Promise.resolve({ profiles: [] });
      const modelsPromise = targetCwd
        ? fetch(`/api/models?cwd=${encodeURIComponent(targetCwd)}`, { cache: "no-store", signal: controller?.signal }).then((r) => r.json())
        : Promise.resolve({ modelList: [] });

      const [settingsRes, profilesRes, modelsRes] = await Promise.allSettled([settingsPromise, profilesPromise, modelsPromise]);
      if (controller?.signal.aborted) return;
      if (settingsRes.status === "fulfilled" && settingsRes.value && !settingsRes.value.error) {
        const data = settingsRes.value as { subagentOverrides?: Record<string, { model?: string; thinking?: string }>; subagentModel?: string };
        setOverrides(data.subagentOverrides && typeof data.subagentOverrides === "object" ? data.subagentOverrides : {});
        setGlobalModel(typeof data.subagentModel === "string" && data.subagentModel.trim() ? data.subagentModel.trim() : null);
      } else {
        setErrorText("服务端设置读取失败");
      }
      if (profilesRes.status === "fulfilled" && Array.isArray(profilesRes.value?.profiles)) {
        setProfiles(profilesRes.value.profiles as SubagentProfile[]);
      }
      if (modelsRes.status === "fulfilled" && Array.isArray(modelsRes.value?.modelList)) {
        setModels(modelsRes.value.modelList as SubagentModelOption[]);
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      setErrorText(err instanceof Error ? err.message : "子 Agent 配置读取失败");
    } finally {
      setLoading(false);
    }
  }, [cwd, sessionId]);

  useEffect(() => {
    void loadData();
    return () => abortRef.current?.abort();
  }, [loadData]);

  const handleSave = async (profileName: string, nextModel: string | null, nextThinking: string | null) => {
    const profKey = profileName.toLowerCase();
    setSavingProfiles((prev) => new Set(prev).add(profKey));
    setRowStatus((prev) => ({ ...prev, [profKey]: "保存中…" }));
    try {
      const res = await fetch("/api/subagents/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileOverride: {
            profile: profileName,
            model: nextModel,
            thinking: nextThinking,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        subagentOverrides?: Record<string, { model?: string; thinking?: string }>;
      };
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.subagentOverrides && typeof data.subagentOverrides === "object") {
        setOverrides(data.subagentOverrides);
      }
      setRowStatus((prev) => ({ ...prev, [profKey]: "已保存" }));
      onStatus(`子 Agent [${profileName}] 配置已保存`);
    } catch (err) {
      setRowStatus((prev) => ({ ...prev, [profKey]: "失败" }));
      onStatus(err instanceof Error ? `子 Agent 配置保存失败: ${err.message}` : "子 Agent 配置保存失败", true);
    } finally {
      setSavingProfiles((prev) => {
        const next = new Set(prev);
        next.delete(profKey);
        return next;
      });
    }
  };

  const modelChoices = useMemo(() => {
    const out: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    for (const m of models) {
      const value = m.provider && m.id ? `${m.provider}/${m.id}` : m.id || "";
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push({ value, label: m.name ? `${m.name} (${value})` : value });
    }
    return out;
  }, [models]);

  return (
    <div className={styles.subagentBox}>
      <div className={styles.subagentHeader}>
        <span className={styles.desc} title={resolvedCwd}>
          {resolvedCwd ? `工作目录：${resolvedCwd}` : "未检测到有效工作目录"}
          {globalModel ? ` · 全局默认：${globalModel}` : ""}
        </span>
        <button type="button" className={styles.btn} disabled={loading || savingProfiles.size > 0} onClick={() => void loadData()}>
          {loading ? "读取中…" : "重新读取"}
        </button>
      </div>
      {errorText ? <span className={`${styles.desc} ${styles.statusError}`}>{errorText}</span> : null}
      {profiles.length === 0 ? (
        <span className={styles.desc}>
          {loading ? "正在读取子 Agent profile 列表…" : resolvedCwd ? "当前工作目录下未检测到可配置的子 Agent profile。" : "请先打开一个项目会话再配置子 Agent 模型。"}
        </span>
      ) : (
        profiles.map((prof) => {
          const profName = String(prof.name || "").trim();
          const profKey = profName.toLowerCase();
          if (!profKey) return null;
          const ov = overrides[profKey] ?? {};
          const currentModel = typeof ov.model === "string" ? ov.model.trim() : "";
          const currentThinking = typeof ov.thinking === "string" ? ov.thinking.trim() : "";
          const isSaving = savingProfiles.has(profKey);
          const scopeLabel = prof.scope === "builtin" ? "内置" : prof.scope === "project" ? "项目" : "全局";
          return (
            <div key={profKey} className={styles.subagentRow}>
              <div className={styles.featureCopy}>
                <span className={styles.featureName}>
                  {prof.displayName || profName} <span className={styles.badge}>{scopeLabel}</span>
                </span>
                {prof.description ? <span className={styles.featureDesc}>{prof.description}</span> : null}
              </div>
              <div className={styles.subagentRowControls}>
                <select
                  className={styles.selectInput}
                  aria-label={`${prof.displayName || profName} 模型`}
                  value={currentModel}
                  disabled={disabled || isSaving || modelChoices.length === 0}
                  onChange={(e) => void handleSave(profName, e.target.value || null, currentThinking || null)}
                >
                  <option value="">{prof.model ? `跟随 profile 默认 (${prof.model})` : "跟随全局/会话模型"}</option>
                  {currentModel && !modelChoices.some((c) => c.value === currentModel) ? (
                    <option value={currentModel}>{currentModel}</option>
                  ) : null}
                  {modelChoices.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <select
                  className={styles.selectInput}
                  aria-label={`${prof.displayName || profName} 思考深度`}
                  value={currentThinking}
                  disabled={disabled || isSaving}
                  onChange={(e) => void handleSave(profName, currentModel || null, e.target.value || null)}
                >
                  {THINKING_LEVEL_OPTIONS.map((lvl) => (
                    <option key={lvl.value} value={lvl.value}>
                      {lvl.label}
                    </option>
                  ))}
                </select>
                {rowStatus[profKey] ? <span className={styles.desc}>{rowStatus[profKey]}</span> : null}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

export function EnhancementsSettingsTab({ cwd, sessionId }: Props) {
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [statusNotice, setStatusNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const [subagentBusy, setSubagentBusy] = useState(false);
  const [pwaStandalone, setPwaStandalone] = useState(false);
  const resetConfirm = useInlineConfirm();
  const persistChainRef = useRef<Promise<void>>(Promise.resolve());

  const showStatus = useCallback((text: string, isError = false) => {
    setStatusNotice({ text, isError });
  }, []);

  const persistSnapshotToServer = useCallback(async () => {
    const task = async () => {
      try {
        const rawSettings = window.localStorage.getItem(ENHANCEMENT_SETTINGS_STORAGE_KEY);
        if (!rawSettings) return;
        const parsed = JSON.parse(rawSettings) as EnhancementConfig;
        if (parsed?.features?.["enhancement-settings-archive"]?.enabled === false) return;
        const values = collectPreferenceSnapshotValues(ENHANCEMENT_SETTINGS_STORAGE_KEY);
        if (Object.keys(values).length === 0) return;
        const serialized = JSON.stringify(values);
        try {
          if (window.localStorage.getItem(ARCHIVED_PREFS_CACHE_KEY) === serialized) return;
        } catch {
          // Ignore storage read failure.
        }
        const opId = createSafeUuid();
        const response = await fetch("/api/enhancement-state/operations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            operations: [
              {
                opId,
                type: "preferences_snapshot",
                timestamp: Date.now(),
                clientId: getOrCreateClientId(),
                values,
              },
            ],
          }),
        });
        if (!response.ok) return;
        const result = (await response.json().catch(() => null)) as {
          ok?: boolean;
          acknowledgedOpIds?: string[];
        } | null;
        if (result?.ok && Array.isArray(result.acknowledgedOpIds) && result.acknowledgedOpIds.includes(opId)) {
          try {
            window.localStorage.setItem(ARCHIVED_PREFS_CACHE_KEY, serialized);
          } catch {
            // Ignore cache write error.
          }
        }
      } catch {
        // Best-effort durable sync; localStorage already updated.
      }
    };
    persistChainRef.current = persistChainRef.current.then(task, task);
    return persistChainRef.current;
  }, []);

  const controller = useMemo(
    () =>
      createPluginRegistryController({
        onSettingsChange: (cfg: EnhancementConfig) => {
          settingsExtensionRegistry.notifyPreferencesChanged(cfg);
          setRevision((v) => v + 1);
          void persistSnapshotToServer();
        },
        onPluginStateChanged: (id: string, enabled: boolean) => {
          dispatchPluginSideEffects(id, enabled);
        },
      }),
    [persistSnapshotToServer],
  );

  // Sync on external storage/settings changes & hydrate from /api/enhancement-state on mount.
  useEffect(() => {
    setPwaStandalone(
      typeof window !== "undefined" &&
        (window.matchMedia?.("(display-mode: standalone)").matches === true ||
          (window.navigator as { standalone?: boolean })?.standalone === true),
    );
    const onExternal = () => setRevision((v) => v + 1);
    window.addEventListener("storage", onExternal);
    window.addEventListener("pi-enh-settings-changed", onExternal);
    window.addEventListener("pi-enh-state-hydrated", onExternal);

    let cancelled = false;
    void fetch("/api/enhancement-state", { cache: "no-store", credentials: "include" })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          ok?: boolean;
          state?: { enhancementSettingsByClient?: Record<string, Record<string, string>> };
        };
      })
      .then((payload) => {
        if (cancelled || !payload?.ok || !payload.state) return;
        const hasLocal = Boolean(window.localStorage.getItem(ENHANCEMENT_SETTINGS_STORAGE_KEY));
        const byClient = (payload.state as { enhancementSettingsByClient?: Record<string, Record<string, string>> })
          .enhancementSettingsByClient;
        if (!hasLocal && byClient && typeof byClient === "object") {
          const clientId = getOrCreateClientId();
          const preferred = byClient[clientId] ?? Object.values(byClient)[0];
          const remoteRaw = preferred?.[ENHANCEMENT_SETTINGS_STORAGE_KEY];
          if (typeof remoteRaw === "string" && remoteRaw.trim()) {
            try {
              window.localStorage.setItem(ENHANCEMENT_SETTINGS_STORAGE_KEY, remoteRaw);
              settingsExtensionRegistry.notifyPreferencesChanged();
              setRevision((v) => v + 1);
            } catch {
              // Ignore storage errors.
            }
          }
        }
      })
      .catch(() => {});

    void syncSubagentDispatchRemoteState({
      clientId: SUBAGENT_DISPATCH_CLIENT_ID,
      prefKey: SUBAGENT_DISPATCH_PREF_KEY,
      originSessionKey: SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY,
      resumeTokenKey: SUBAGENT_DISPATCH_RESUME_TOKEN_KEY,
      moduleId: SUBAGENT_DISPATCH_MODULE_ID,
      getCurrentSessionId: () => sessionId || "",
      isModuleEnabled: controller.isModuleEnabled,
      setModuleEnabled: controller.setModuleEnabled,
      generateDecorationOpUuid: createSafeUuid,
      getDurableStateBaseUrl: () => "/api",
      getDurableStateInstanceParam: () => (window.location.port === "30142" ? "30142" : "30141"),
      fetchSubagentJson: async (url, opts) => {
        const res = await fetch(url, { ...opts, cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || data.error) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
        return data;
      },
    }).then((changed) => {
      if (!cancelled && changed) setRevision((v) => v + 1);
    });

    return () => {
      cancelled = true;
      window.removeEventListener("storage", onExternal);
      window.removeEventListener("pi-enh-settings-changed", onExternal);
      window.removeEventListener("pi-enh-state-hydrated", onExternal);
    };
  }, [controller, sessionId]);

  const pluginsById = useMemo(() => {
    const map = new Map<string, EnhancementPluginEntry>();
    for (const p of ENHANCEMENT_PLUGINS) map.set(p.id, p);
    return map;
  }, []);

  const categories = useMemo(
    () => [...new Set(ENHANCEMENT_MODULES.map((m) => m.category))],
    [],
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const enabledCount = useMemo(() => ENHANCEMENT_MODULES.filter((m) => (controller.getModuleState(m.id)?.active ?? 0) > 0).length, [controller, revision]);

  const filteredModules = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return ENHANCEMENT_MODULES.filter((mod) => {
      if (category !== "all" && mod.category !== category) return false;
      if (!q) return true;
      const featureText = mod.features
        .map((fid) => {
          const p = pluginsById.get(fid);
          return p ? `${p.name} ${p.desc}` : "";
        })
        .join(" ");
      return `${mod.name} ${mod.desc} ${mod.category} ${featureText}`.toLocaleLowerCase().includes(q);
    });
  }, [category, pluginsById, query]);

  const commitSubagentDispatch = useCallback(
    async (enabled: boolean) => {
      return commitSubagentDispatchRemoteState(enabled, {
        clientId: SUBAGENT_DISPATCH_CLIENT_ID,
        prefKey: SUBAGENT_DISPATCH_PREF_KEY,
        originSessionKey: SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY,
        resumeTokenKey: SUBAGENT_DISPATCH_RESUME_TOKEN_KEY,
        moduleId: SUBAGENT_DISPATCH_MODULE_ID,
        getCurrentSessionId: () => sessionId || "",
        isModuleEnabled: controller.isModuleEnabled,
        setModuleEnabled: controller.setModuleEnabled,
        generateDecorationOpUuid: createSafeUuid,
        getDurableStateBaseUrl: () => "/api",
        getDurableStateInstanceParam: () => (window.location.port === "30142" ? "30142" : "30141"),
        fetchSubagentJson: async (url, opts) => {
          const res = await fetch(url, { ...opts, cache: "no-store" });
          const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
          if (!res.ok || data.error) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
          return data;
        },
      });
    },
    [controller, sessionId],
  );

  const handleToggleModule = async (mod: EnhancementModuleEntry) => {
    if (mod.id === SUBAGENT_DISPATCH_MODULE_ID) {
      if (subagentBusy) return;
      const nextEnabled = !controller.isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
      setSubagentBusy(true);
      try {
        await commitSubagentDispatch(nextEnabled);
        if (nextEnabled) {
          const st = controller.getModuleState(SUBAGENT_DISPATCH_MODULE_ID);
          if (st && st.selected === 0) {
            for (const fid of mod.features) {
              if (pluginsById.get(fid)?.defaultEnabled) controller.setPluginEnabled(fid, true);
            }
          }
        }
        showStatus(`子 Agent 调度已${nextEnabled ? "开启" : "关闭"}`);
      } catch (err) {
        showStatus(`保存子 Agent 调度总开关失败: ${err instanceof Error ? err.message : "请求异常"}`, true);
      } finally {
        setSubagentBusy(false);
        setRevision((v) => v + 1);
      }
      return;
    }
    controller.toggleModuleFromPanel(mod.id);
    setRevision((v) => v + 1);
  };

  const handleBatchModules = async (enableAll: boolean) => {
    if (subagentBusy) return;
    setSubagentBusy(true);
    const prevSubagent = controller.isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
    try {
      await commitSubagentDispatch(enableAll);
      for (const mod of ENHANCEMENT_MODULES) {
        if (mod.id !== SUBAGENT_DISPATCH_MODULE_ID) controller.setModuleEnabled(mod.id, enableAll);
      }
      showStatus(enableAll ? "已恢复全部增强模块" : "已关闭全部增强模块（子功能偏好已保留）");
    } catch (err) {
      controller.setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagent);
      showStatus(`批量更新失败: ${err instanceof Error ? err.message : "请求异常"}`, true);
    } finally {
      setSubagentBusy(false);
      setRevision((v) => v + 1);
    }
  };

  const handleResetDefaults = async () => {
    if (subagentBusy) return;
    setSubagentBusy(true);
    const prevSubagent = controller.isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
    try {
      await commitSubagentDispatch(true);
      controller.resetEnhancementSettings();
      showStatus("已恢复默认增强设置");
    } catch (err) {
      controller.setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagent);
      showStatus(`恢复默认失败: ${err instanceof Error ? err.message : "请求异常"}`, true);
    } finally {
      setSubagentBusy(false);
      setRevision((v) => v + 1);
    }
  };

  const handleSettingChange = (featureId: string, key: string, rawVal: string | number) => {
    const val = controller.setPluginSetting(featureId, key, rawVal);
    if (key === "maxRows") {
      try {
        window.localStorage.setItem("pi-enh-composer-max-rows", String(val));
        window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: val } }));
      } catch {
        // Ignore storage error.
      }
    }
    setRevision((v) => v + 1);
  };

  const handlePluginAction = async (actionType: string) => {
    if (actionType === "clear-session-cache") {
      try {
        await clearSessionCache();
        showStatus("已清空会话缓存");
      } catch {
        showStatus("清空会话缓存失败", true);
      }
    } else if (actionType === "download-crash-diagnostics") {
      try {
        const payload = {
          exportedAt: new Date().toISOString(),
          url: typeof window !== "undefined" ? window.location.href : "",
          userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
          connectionDiagnostics: (() => {
            try {
              const raw = window.localStorage.getItem("pi-web:connection-diagnostics:v1");
              return raw ? JSON.parse(raw) : null;
            } catch {
              return null;
            }
          })(),
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const href = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = href;
        link.download = `pi-client-diagnostics-${Date.now()}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
        showStatus("已导出本地连接与异常诊断");
      } catch {
        showStatus("导出异常诊断失败", true);
      }
    } else if (actionType === "request-desktop-notification") {
      if (typeof Notification === "undefined") {
        showStatus("当前浏览器不支持桌面通知", true);
        return;
      }
      const perm = await Notification.requestPermission();
      showStatus(perm === "granted" ? "已授权浏览器桌面通知" : `桌面通知权限状态：${perm}`, perm !== "granted");
    } else if (actionType === "sync-pinned-manifest") {
      await syncManifestPinnedEntriesNative(true);
      showStatus("已同步置顶配置，正在刷新…");
      window.setTimeout(() => window.location.reload(), 350);
    }
  };

  const suiteVersion =
    typeof window !== "undefined"
      ? String((window as unknown as { __PI_WEB_STANDALONE_VERSION__?: string }).__PI_WEB_STANDALONE_VERSION__ || process.env.NEXT_PUBLIC_APP_VERSION || "1.40.0").replace(/^v/, "")
      : "1.40.0";

  const maxRows = Number(controller.getPluginSetting("codex-composer-layout", "maxRows")) || 4;
  const swipeDistance = Number(controller.getPluginSetting("mobile-swipe-drawer", "swipeDistance")) || 30;
  const isFiltering = Boolean(query.trim() || category !== "all");

  return (
    <div className={styles.root}>
      <section className={styles.toolbar} aria-label="增强模块管理工具栏">
        <div className={styles.headingRow}>
          <div className={styles.titleWrap}>
            <h2 className={styles.title}>增强插件</h2>
            <span className={styles.badge}>v{suiteVersion}</span>
            <span className={`${styles.badge} ${styles.badgeAccent}`} data-enabled-count>
              {enabledCount} / {ENHANCEMENT_MODULES.length} 个模块已启用
            </span>
          </div>
          <div className={styles.actions} aria-label="批量操作">
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => void forceHardReloadApp()}
              title="穿透 HTTP 强缓存更新前端静态资源并强制刷新"
            >
              强制刷新
            </button>
            <button type="button" className={styles.btn} disabled={subagentBusy} onClick={() => void handleBatchModules(true)}>
              全部恢复
            </button>
            <button type="button" className={styles.btn} disabled={subagentBusy} onClick={() => void handleBatchModules(false)}>
              全部关闭
            </button>
            <button
              type="button"
              className={`${styles.btn} ${resetConfirm.isConfirming("reset-defaults") ? styles.btnDangerConfirm : ""}`}
              data-inline-confirm-id="reset-defaults"
              disabled={subagentBusy}
              onClick={() => resetConfirm.armOrConfirm("reset-defaults", () => void handleResetDefaults())}
            >
              {resetConfirm.isConfirming("reset-defaults") ? "确认恢复默认" : "恢复默认"}
            </button>
          </div>
        </div>

        <div className={styles.subtitleRow}>
          <span>模块总开关支持一键启停并保留子项选择；所有变更自动写入本地与持久状态并实时生效。</span>
          {statusNotice ? (
            <span role="status" className={`${styles.statusNotice} ${statusNotice.isError ? styles.statusError : ""}`}>
              {statusNotice.text}
            </span>
          ) : null}
        </div>

        <div className={styles.filterRow} role="search">
          <label className={styles.searchWrap}>
            <svg className={styles.searchIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              className={styles.searchInput}
              data-plugin-search
              aria-label="搜索增强模块"
              placeholder="搜索模块或子功能…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className={styles.categories} role="group" aria-label="按类别筛选">
            <button
              type="button"
              className={`${styles.categoryBtn} ${category === "all" ? styles.categoryBtnActive : ""}`}
              aria-pressed={category === "all"}
              onClick={() => setCategory("all")}
            >
              全部
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`${styles.categoryBtn} ${category === cat ? styles.categoryBtnActive : ""}`}
                aria-pressed={category === cat}
                onClick={() => setCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
          <span className={styles.resultCount} data-plugin-count aria-live="polite">
            {isFiltering ? `显示 ${filteredModules.length} / ${ENHANCEMENT_MODULES.length} 个模块` : `共 ${ENHANCEMENT_MODULES.length} 个模块`}
          </span>
        </div>
      </section>

      <section className={styles.card}>
        <h3 className={styles.cardTitle}>快捷交互参数</h3>
        <div className={styles.quickGrid}>
          <div className={styles.quickItem}>
            <span className={styles.quickItemTitle}>输入框默认自适应行数</span>
            <div className={styles.quickControlRow}>
              <input
                type="range"
                className={styles.rangeInput}
                min={2}
                max={16}
                step={1}
                value={maxRows}
                aria-label="输入框自适应最大行数滑块"
                onChange={(e) => handleSettingChange("codex-composer-layout", "maxRows", e.target.value)}
              />
              <input
                type="number"
                inputMode="numeric"
                className={styles.numberInput}
                min={2}
                max={16}
                step={1}
                value={maxRows}
                aria-label="输入框自适应最大行数"
                onChange={(e) => handleSettingChange("codex-composer-layout", "maxRows", e.target.value)}
              />
              <span className={styles.unit}>行</span>
            </div>
            <span className={styles.desc}>默认 4 行，超出此行数后显示内部滚动条。</span>
          </div>

          <div className={styles.quickItem}>
            <span className={styles.quickItemTitle}>手机端滑动手势触发距离</span>
            <div className={styles.quickControlRow}>
              <input
                type="range"
                className={styles.rangeInput}
                min={10}
                max={120}
                step={5}
                value={swipeDistance}
                aria-label="手机滑动手势灵敏度滑块"
                onChange={(e) => handleSettingChange("mobile-swipe-drawer", "swipeDistance", e.target.value)}
              />
              <input
                type="number"
                inputMode="numeric"
                className={styles.numberInput}
                min={10}
                max={120}
                step={5}
                value={swipeDistance}
                aria-label="手机滑动手势灵敏度"
                onChange={(e) => handleSettingChange("mobile-swipe-drawer", "swipeDistance", e.target.value)}
              />
              <span className={styles.unit}>px</span>
            </div>
            <span className={styles.desc}>横滑达到设定距离时平滑收起侧边栏。</span>
          </div>
        </div>
      </section>

      <details className={styles.pwaDetails}>
        <summary className={styles.pwaSummary}>
          <span>移动端与 PWA 独立应用模式</span>
          <span className={styles.badge}>{pwaStandalone ? "原生 PWA 独立运行中" : "浏览器标签页模式"}</span>
        </summary>
        <div className={styles.pwaBody}>
          <span className={styles.desc}>
            {pwaStandalone
              ? "当前以独立 App 模式运行，已获得完整安全区域适配。"
              : "局域网 HTTP 环境如需安装为桌面/手机 PWA，可复制当前源地址并在浏览器 Flags 中放行。"}
          </span>
          <button
            type="button"
            className={styles.btn}
            onClick={() => {
              const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:30141";
              void copyTextSafe(origin).then((ok) => {
                showStatus(ok ? `已复制局域网源地址：${origin}` : `请手动复制地址：${origin}`, !ok);
              });
            }}
          >
            复制当前源地址
          </button>
        </div>
      </details>

      <div className={styles.moduleList}>
        {filteredModules.length === 0 ? (
          <div className={styles.emptyState}>未找到匹配的增强模块，请尝试更换搜索词或筛选类别。</div>
        ) : (
          filteredModules.map((mod) => {
            const modState = controller.getModuleState(mod.id);
            const modEnabled = controller.isModuleEnabled(mod.id);
            const modLocked = Boolean(mod.alwaysOn || mod.alwaysOff);
            const moduleSettings = Array.isArray(mod.settings) ? mod.settings : [];
            return (
              <section
                key={mod.id}
                data-module-row={mod.id}
                className={`${styles.moduleCard} ${!modEnabled ? styles.moduleCardDisabled : ""}`}
              >
                <div className={styles.moduleHeader}>
                  <div className={styles.moduleTitleGroup}>
                    <div className={styles.moduleTitleLine}>
                      <span className={styles.moduleName}>{mod.name}</span>
                      <span className={styles.badge}>{mod.category}</span>
                      <span className={styles.badge}>{getModuleStatusLabel(modState, mod)}</span>
                    </div>
                    <span className={styles.desc}>{mod.desc}</span>
                  </div>
                  <div className={styles.moduleControls}>
                    <ConfigSwitch
                      checked={modEnabled}
                      disabled={modLocked || (mod.id === SUBAGENT_DISPATCH_MODULE_ID && subagentBusy)}
                      label={mod.name}
                      onChange={() => void handleToggleModule(mod)}
                    />
                  </div>
                </div>

                <div className={styles.featureList}>
                  {mod.features.map((fid) => {
                    const plugin = pluginsById.get(fid);
                    if (!plugin) return null;
                    const selected = controller.isPluginSelected(plugin.id);
                    const featureLocked = Boolean(plugin.alwaysOn || plugin.alwaysOff);
                    const controlDisabled = !modEnabled || featureLocked;
                    return (
                      <div key={plugin.id} className={styles.featureRow} data-plugin-row={plugin.id}>
                        <div className={styles.featureCopy}>
                          <span className={styles.featureName}>{plugin.name}</span>
                          <span className={styles.featureDesc}>{plugin.desc}</span>
                          {plugin.id === "session-attention-sound" ? (
                            <div style={{ marginTop: 4 }}>
                              <button
                                type="button"
                                className={styles.btn}
                                disabled={controlDisabled}
                                onClick={playAttentionSoundPreview}
                              >
                                试听审批提示音
                              </button>
                            </div>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={selected}
                          aria-label={plugin.name}
                          className="config-switch"
                          data-plugin-toggle={plugin.id}
                          disabled={controlDisabled}
                          onClick={() => {
                            if (!controlDisabled) {
                              controller.setPluginEnabled(plugin.id, !selected);
                              setRevision((v) => v + 1);
                            }
                          }}
                        >
                          <span className="config-switch-knob" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {moduleSettings.length > 0 ? (
                  <div className={styles.moduleSettings}>
                    {moduleSettings.map((item: {
                      kind?: string;
                      featureId?: string;
                      key?: string;
                      label?: string;
                      unit?: string;
                      action?: string;
                    }, idx: number) => {
                      if (item.kind === "subagent-model") {
                        const featureActive = item.featureId ? controller.isPluginEnabled(item.featureId) : true;
                        return (
                          <SubagentModelOverridesCard
                            key={`${mod.id}-subagent-${idx}`}
                            cwd={cwd}
                            sessionId={sessionId}
                            disabled={!modEnabled || !featureActive}
                            onStatus={showStatus}
                          />
                        );
                      }
                      if (item.kind === "action" && item.action) {
                        return (
                          <div key={`${mod.id}-action-${item.action}`} className={styles.settingRow}>
                            <span>{item.label}</span>
                            <button
                              type="button"
                              className={styles.btn}
                              disabled={!modEnabled}
                              onClick={() => void handlePluginAction(item.action!)}
                            >
                              {item.label}
                            </button>
                          </div>
                        );
                      }
                      if (item.kind === "setting" && item.featureId && item.key) {
                        const def = ENHANCEMENT_PLUGIN_SETTINGS[item.featureId]?.[item.key] as PluginSettingDefinition | undefined;
                        if (!def) return null;
                        const currentVal = controller.getPluginSetting(item.featureId, item.key);
                        const featureDisabled = !modEnabled || !controller.isPluginEnabled(item.featureId);
                        const labelMap = SETTING_OPTION_LABELS[`${item.featureId}:${item.key}`];
                        if (def.type === "select" && Array.isArray(def.options)) {
                          return (
                            <div key={`${item.featureId}:${item.key}`} className={styles.settingRow}>
                              <span>{item.label}</span>
                              <div className={styles.settingControl}>
                                <select
                                  className={styles.selectInput}
                                  aria-label={item.label}
                                  value={String(currentVal ?? def.defaultValue)}
                                  disabled={featureDisabled}
                                  onChange={(e) => handleSettingChange(item.featureId!, item.key!, e.target.value)}
                                >
                                  {def.options.map((opt) => (
                                    <option key={String(opt)} value={String(opt)}>
                                      {labelMap?.[String(opt)] ?? `${opt}${item.unit ? ` ${item.unit}` : ""}`}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          );
                        }
                        if (def.type === "number" || def.type === "range") {
                          return (
                            <div key={`${item.featureId}:${item.key}`} className={styles.settingRow}>
                              <span>{item.label}</span>
                              <div className={styles.settingControl}>
                                {def.type === "range" ? (
                                  <input
                                    type="range"
                                    className={styles.rangeInput}
                                    min={def.min}
                                    max={def.max}
                                    step={def.step ?? 1}
                                    value={Number(currentVal ?? def.defaultValue)}
                                    disabled={featureDisabled}
                                    aria-label={`${item.label}滑块`}
                                    onChange={(e) => handleSettingChange(item.featureId!, item.key!, e.target.value)}
                                  />
                                ) : null}
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  className={styles.numberInput}
                                  min={def.min}
                                  max={def.max}
                                  step={def.step ?? 1}
                                  value={Number(currentVal ?? def.defaultValue)}
                                  disabled={featureDisabled}
                                  aria-label={item.label}
                                  onChange={(e) => handleSettingChange(item.featureId!, item.key!, e.target.value)}
                                />
                                {item.unit ? <span className={styles.unit}>{item.unit}</span> : null}
                              </div>
                            </div>
                          );
                        }
                      }
                      return null;
                    })}
                  </div>
                ) : null}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
