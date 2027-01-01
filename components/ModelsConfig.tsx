"use client";

import { useState, useEffect, useCallback, useDeferredValue, useMemo, useRef } from "react";
import type { DiscoveredModel } from "@/lib/model-discovery";
import { useI18n } from "@/hooks/useI18n";
import {
  getLastSettingsSelection,
  setLastSettingsSelection,
} from "@/lib/settings-navigation";
import {
  fetchCachedSettingsJson,
  invalidateSettingsPrefetch,
  readCachedSettingsJson,
} from "@/lib/settings-tab-prefetch";
import {
  collectModelRenames,
  discoveredModelToEntry,
  moveModelEntry,
  removeModelEntries,
  savedModelIds,
  sortModelEntries,
  stripAuthoritativeModelsConfigFields,
  trackAddedModels,
  type ModelOrderChange,
} from "./models-config-helpers";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigFooter,
  ConfigPanelShell,
  ConfigSplitView,
} from "./SettingsUi";
import {
  EnabledModelsBanner,
  useEnabledModels,
} from "./EnabledModelsSection";
import {
  customSelectionExists,
  readRememberedSelection,
  type ApiKeyProvider,
  type ModelEntry,
  type ModelsJson,
  type OAuthProvider,
  type ProviderEntry,
  type Selection,
} from "./models-config/models-config-types";
import { ProviderDetail } from "./models-config/ProviderDetail";
import { ModelDetail } from "./models-config/ModelDetail";
import { OAuthDetail, ApiKeyDetail } from "./models-config/ProviderAuthDetails";
import { AddProviderPicker } from "./models-config/AddProviderPicker";
import { ModelsProviderDropdown } from "./models-config/ModelsProviderDropdown";

// ── Helpers ──────────────────────────────────────────────────────────────────

function hasEmptyModelId(cfg: ModelsJson): boolean {
  return Object.values(cfg.providers ?? {}).some((p) => (p.models ?? []).some((m) => !m.id || !m.id.trim()));
}

// ── Main component ────────────────────────────────────────────────────────────

export function ModelsConfig({ onClose, embedded = false, cwd = null }: {
  onClose: () => void; embedded?: boolean; cwd?: string | null;
}) {
  const { t } = useI18n();
  // `enabledModels` lives in pi's settings, not models.json, so these switches
  // apply immediately instead of waiting for this panel's Save button.
  const enabledModels = useEnabledModels(cwd);
  const [initialCachedConfig] = useState(() => {
    const hit = readCachedSettingsJson<ModelsJson>("/api/models-config");
    return hit ? stripAuthoritativeModelsConfigFields(hit.providers ? hit : { ...hit, providers: {} }) : null;
  });
  const [initialCachedAuth] = useState(() =>
    readCachedSettingsJson<{ oauthProviders?: OAuthProvider[]; apiKeyProviders?: ApiKeyProvider[] }>("/api/auth/providers"),
  );
  const [config, setConfig] = useState<ModelsJson>(() => initialCachedConfig ?? { providers: {} });
  const configRef = useRef(config);
  configRef.current = config;
  const [loading, setLoading] = useState(() => !initialCachedConfig);
  const [savedConfigJson, setSavedConfigJson] = useState<string | null>(() =>
    initialCachedConfig ? JSON.stringify(initialCachedConfig) : null,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Set when models.json could not be read. Saving stays disabled: the draft
  // would not contain the file's providers, and a save replaces the whole file.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(() => {
    const remembered = readRememberedSelection();
    if (!initialCachedConfig) return remembered;
    if (remembered && customSelectionExists(initialCachedConfig, remembered)) return remembered;
    const keys = Object.keys(initialCachedConfig.providers ?? {});
    return keys[0] ? { type: "provider", name: keys[0] } : null;
  });
  const [oauthProviders, setOauthProviders] = useState<OAuthProvider[]>(() =>
    Array.isArray(initialCachedAuth?.oauthProviders) ? initialCachedAuth.oauthProviders : [],
  );
  const [apiKeyProviders, setApiKeyProviders] = useState<ApiKeyProvider[]>(() =>
    Array.isArray(initialCachedAuth?.apiKeyProviders) ? initialCachedAuth.apiKeyProviders : [],
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const mountedRef = useRef(true);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const queuedSnapshotRef = useRef<ModelsJson | null>(null);
  const persistConfigSnapshotRef = useRef<((snapshot: ModelsJson) => Promise<void>) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    };
  }, []);
  /** Provider ids as models.json has them on disk, and where renames moved them. */
  const savedProvidersRef = useRef<Set<string>>(new Set());
  const renamesRef = useRef<Map<string, string>>(new Map());
  /**
   * Per provider, the model id saved at each slot, or null for a model added
   * since. Mirroring the draft's array moves is what lets a save tell a rename
   * from an unrelated edit without guessing.
   */
  const savedModelIdsRef = useRef<Map<string, (string | null)[]>>(new Map());

  const loadAuthProviders = useCallback((useCache: boolean) => {
    fetchCachedSettingsJson<{ oauthProviders?: OAuthProvider[]; apiKeyProviders?: ApiKeyProvider[] }>(
      "/api/auth/providers",
      { bypassCache: !useCache },
    )
      .then((d) => {
        if (Array.isArray(d.oauthProviders)) setOauthProviders(d.oauthProviders);
        if (Array.isArray(d.apiKeyProviders)) setApiKeyProviders(d.apiKeyProviders);
      })
      .catch(() => {});
  }, []);

  const refreshEnabledModels = enabledModels.refresh;
  const refreshAuthProviders = useCallback(() => {
    invalidateSettingsPrefetch("/api/auth/providers");
    invalidateSettingsPrefetch("/api/models/enabled");
    loadAuthProviders(false);
    refreshEnabledModels();
  }, [loadAuthProviders, refreshEnabledModels]);

  useEffect(() => {
    fetchCachedSettingsJson<ModelsJson>("/api/models-config")
      .then((d) => {
        const normalized = stripAuthoritativeModelsConfigFields(d.providers ? d : { ...d, providers: {} });
        setConfig(normalized);
        setSavedConfigJson(JSON.stringify(normalized));
        savedProvidersRef.current = new Set(Object.keys(normalized.providers ?? {}));
        savedModelIdsRef.current = savedModelIds(normalized);
        const keys = Object.keys(normalized.providers ?? {});
        setSelection((current) => current && customSelectionExists(normalized, current)
          ? current
          : keys[0]
            ? { type: "provider", name: keys[0] }
            : null);
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
    loadAuthProviders(true);
  }, [loadAuthProviders]);

  useEffect(() => {
    if (selection) setLastSettingsSelection("models", JSON.stringify(selection));
  }, [selection]);

  const addCustomProvider = useCallback(() => {
    let finalName = "new-provider";
    let n = 1;
    while (config.providers?.[finalName]) finalName = `new-provider-${n++}`;
    setConfig((prev) => ({ ...prev, providers: { ...(prev.providers ?? {}), [finalName]: { api: "openai-completions" } } }));
    setSelection({ type: "provider", name: finalName });
  }, [config.providers]);

  const updateProvider = useCallback((name: string, p: ProviderEntry) => {
    setConfig((prev) => ({ ...prev, providers: { ...(prev.providers ?? {}), [name]: p } }));
  }, []);

  const renameProvider = useCallback((oldName: string, newName: string) => {
    // Remember where each saved provider ended up, so the enabledModels entries
    // can follow it on save instead of pointing at an id that no longer exists.
    const renames = renamesRef.current;
    let original = oldName;
    for (const [from, to] of renames) {
      if (to !== oldName) continue;
      original = from;
      break;
    }
    if (original === newName) renames.delete(original);
    else if (savedProvidersRef.current.has(original)) renames.set(original, newName);
    const slots = savedModelIdsRef.current.get(oldName);
    if (slots) {
      savedModelIdsRef.current.delete(oldName);
      savedModelIdsRef.current.set(newName, slots);
    }
    setConfig((prev) => {
      const entries = Object.entries(prev.providers ?? {});
      const idx = entries.findIndex(([k]) => k === oldName);
      if (idx === -1) return prev;
      entries[idx] = [newName, entries[idx][1]];
      return { ...prev, providers: Object.fromEntries(entries) };
    });
    setSelection((prev) => {
      if (!prev) return prev;
      if (prev.type === "provider" && prev.name === oldName) return { type: "provider", name: newName };
      if (prev.type === "model" && prev.providerName === oldName) return { ...prev, providerName: newName };
      return prev;
    });
  }, []);

  const deleteProvider = useCallback((name: string) => {
    savedModelIdsRef.current.delete(name);
    const remaining = Object.keys(configRef.current.providers ?? {}).filter((key) => key !== name);
    setConfig((prev) => {
      const providers = { ...(prev.providers ?? {}) };
      delete providers[name];
      return { ...prev, providers };
    });
    setSelection(remaining.length > 0 ? { type: "provider", name: remaining[0] } : null);
  }, []);

  const addModel = useCallback((providerName: string) => {
    trackAddedModels(savedModelIdsRef.current, providerName, 1);
    const nextIndex = configRef.current.providers?.[providerName]?.models?.length ?? 0;
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? []), { id: "" }];
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
    setSelection({ type: "model", providerName, index: nextIndex });
  }, []);

  const addDiscoveredModels = useCallback((providerName: string, discovered: DiscoveredModel[]) => {
    setConfig((prev) => {
      const known = new Set((prev.providers?.[providerName]?.models ?? []).map((model) => model.id));
      trackAddedModels(
        savedModelIdsRef.current,
        providerName,
        discovered.filter((model) => !known.has(model.id)).length,
      );
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      const existingIds = new Set(models.map((model) => model.id));
      for (const discoveredModel of discovered) {
        if (existingIds.has(discoveredModel.id)) continue;
        existingIds.add(discoveredModel.id);
        models.push(discoveredModelToEntry(discoveredModel));
      }
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, []);

  const persistConfigSnapshot = useCallback(async (config: ModelsJson) => {
    if (loadError) return;
    if (savingRef.current) {
      queuedSnapshotRef.current = config;
      return;
    }
    savingRef.current = true;
    if (savedTimerRef.current) {
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    if (mountedRef.current) {
      setSaving(true);
      setSaveError(null);
      setSavedOk(false);
    }
    try {
      const sanitizedConfig = stripAuthoritativeModelsConfigFields(config);
      invalidateSettingsPrefetch("/api/models-config");
      const res = await fetch("/api/models-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sanitizedConfig),
      });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!mountedRef.current) return;
      if (!res.ok || d.error) setSaveError(d.error ?? `HTTP ${res.status}`);
      else {
        setSavedConfigJson(JSON.stringify(config));
        setSavedOk(true);
        savedTimerRef.current = setTimeout(() => {
          savedTimerRef.current = null;
          if (mountedRef.current) setSavedOk(false);
        }, 2000);
        // models.json just changed under the switches: providers may have been
        // renamed, models added, deleted or renamed. Re-verify the stored
        // patterns against the new catalog and re-read.
        const renames = [...renamesRef.current].map(([from, to]) => ({ from, to }));
        const modelRenames = collectModelRenames(config, savedModelIdsRef.current, renamesRef.current);
        savedProvidersRef.current = new Set(Object.keys(config.providers ?? {}));
        savedModelIdsRef.current = savedModelIds(config);
        renamesRef.current.clear();
        enabledModels.resync(renames, modelRenames);
      }
    } catch (e) {
      if (mountedRef.current) setSaveError(String(e));
    } finally {
      invalidateSettingsPrefetch("/api/models-config");
      invalidateSettingsPrefetch("/api/auth/providers");
      invalidateSettingsPrefetch("/api/models/enabled");
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
      const nextQueued = queuedSnapshotRef.current;
      queuedSnapshotRef.current = null;
      if (nextQueued && mountedRef.current) {
        void persistConfigSnapshotRef.current?.(nextQueued);
      }
    }
  }, [enabledModels, loadError]);
  persistConfigSnapshotRef.current = persistConfigSnapshot;

  const handleSave = useCallback(() => persistConfigSnapshot(configRef.current), [persistConfigSnapshot]);

  const updateModel = useCallback((providerName: string, index: number, m: ModelEntry) => {
    const prevConfig = configRef.current;
    const prevProvider = prevConfig.providers?.[providerName] ?? {};
    const prevModels = [...(prevProvider.models ?? [])];
    const prevModel = prevModels[index];
    prevModels[index] = m;
    const nextConfig: ModelsJson = {
      ...prevConfig,
      providers: { ...(prevConfig.providers ?? {}), [providerName]: { ...prevProvider, models: prevModels } },
    };
    configRef.current = nextConfig;
    setConfig(nextConfig);
    const isDiscreteChange = Boolean(
      prevModel
      && prevModel.id === m.id
      && prevModel.name === m.name
      && prevModel.contextWindow === m.contextWindow
      && prevModel.maxTokens === m.maxTokens
      && prevModel.cost === m.cost
      && prevModel.headers === m.headers
      && (prevModel.reasoning !== m.reasoning || prevModel.input !== m.input || prevModel.api !== m.api || prevModel.compat !== m.compat),
    );
    if (isDiscreteChange && !loading && !loadError && !hasEmptyModelId(nextConfig)) {
      void persistConfigSnapshot(nextConfig);
    }
  }, [loadError, loading, persistConfigSnapshot]);

  const applyModelOrder = useCallback((change: ModelOrderChange<ModelsJson> | null) => {
    if (!change) return;
    configRef.current = change.config;
    setConfig(change.config);
    setSavedOk(false);
    setSaveError(null);
    setSelection((current) => current?.type === "model" && current.providerName === change.providerName
      ? { ...current, index: change.order.indexOf(current.index) }
      : current);
    if (!loading && !loadError && !hasEmptyModelId(change.config)) {
      void persistConfigSnapshot(change.config);
    }
  }, [loadError, loading, persistConfigSnapshot]);

  const moveModel = useCallback((providerName: string, from: number, to: number) => {
    if (saving || loadError) return;
    applyModelOrder(moveModelEntry(configRef.current, savedModelIdsRef.current, providerName, from, to));
  }, [applyModelOrder, loadError, saving]);

  const sortModels = useCallback((providerName: string) => {
    if (saving || loadError) return;
    applyModelOrder(sortModelEntries(configRef.current, savedModelIdsRef.current, providerName));
  }, [applyModelOrder, loadError, saving]);

  const removeModel = useCallback((providerName: string, index: number) => {
    savedModelIdsRef.current.get(providerName)?.splice(index, 1);
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      models.splice(index, 1);
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models: models.length ? models : undefined } } };
    });
    setSelection({ type: "provider", name: providerName });
  }, []);

  const deleteModels = useCallback((providerName: string, indices: number[]) => {
    if (saving || loadError || indices.length === 0) return;
    const next = removeModelEntries(configRef.current, savedModelIdsRef.current, providerName, indices);
    if (!next) return;
    configRef.current = next;
    setConfig(next);
    setSavedOk(false);
    setSaveError(null);
    if (!loading && !hasEmptyModelId(next)) {
      void persistConfigSnapshot(next);
    }
  }, [loadError, loading, persistConfigSnapshot, saving]);

  const providers = useMemo(() => Object.entries(config.providers ?? {}), [config.providers]);
  const deferredProviders = useDeferredValue(providers);
  const activeOAuth = useMemo(() => oauthProviders.filter((p) => p.loggedIn), [oauthProviders]);
  const activeApiKey = useMemo(() => apiKeyProviders.filter((p) => p.configured), [apiKeyProviders]);

  // Resolve current detail
  const detailContent = (() => {
    if (!selection) return null;
    if (selection.type === "oauth") {
      const p = oauthProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <OAuthDetail key={p.id} provider={p} onRefresh={refreshAuthProviders} enabledModels={enabledModels} />;
    }
    if (selection.type === "apikey") {
      const p = apiKeyProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <ApiKeyDetail key={p.id} provider={p} onRefresh={refreshAuthProviders} enabledModels={enabledModels} />;
    }
    if (selection.type === "provider") {
      const provider = config.providers?.[selection.name];
      if (!provider) return null;
      return (
        <ProviderDetail
          key={selection.name}
          name={selection.name}
          provider={provider}
          onChange={(p) => updateProvider(selection.name, p)}
          onRename={(n) => renameProvider(selection.name, n)}
          onDelete={() => deleteProvider(selection.name)}
          onAddModels={(models) => addDiscoveredModels(selection.name, models)}
          enabledModels={enabledModels}
          disabled={saving || loadError !== null}
          onAddModel={() => addModel(selection.name)}
          onSelectModel={(index) => setSelection({ type: "model", providerName: selection.name, index })}
          onMoveModel={(from, to) => moveModel(selection.name, from, to)}
          onSortModels={() => sortModels(selection.name)}
          onDeleteModels={(indices) => deleteModels(selection.name, indices)}
        />
      );
    }
    const provider = config.providers?.[selection.providerName];
    const model = provider?.models?.[selection.index];
    if (!model) return null;
    return (
      <ModelDetail
        key={`${selection.providerName}-${selection.index}`}
        providerName={selection.providerName}
        provider={provider}
        model={model}
        onChange={(m) => updateModel(selection.providerName, selection.index, m)}
        onDelete={() => removeModel(selection.providerName, selection.index)}
        onBack={() => setSelection({ type: "provider", name: selection.providerName })}
      />
    );
  })();

  const hasUnsavedConfigChanges = !loading && loadError === null && savedConfigJson !== null && JSON.stringify(config) !== savedConfigJson;
  const showSaveButton = hasUnsavedConfigChanges || saving || savedOk;
  const showFooter = !embedded || showSaveButton || Boolean(loadError || saveError);

  return (
    <>
    <ConfigPanelShell embedded={embedded} title={t("common.models")} subtitle="~/.pi/agent/models.json" closeLabel={t("i18n.close")} onClose={onClose}>
      <div className="models-config-layout has-provider-dropdown">
        <EnabledModelsBanner controller={enabledModels} />

        {/* Body */}
        <ConfigSplitView className="has-entity-picker">
          <ModelsProviderDropdown
            activeOAuth={activeOAuth}
            activeApiKey={activeApiKey}
            allOAuth={oauthProviders}
            allApiKey={apiKeyProviders}
            customProviders={deferredProviders}
            selection={selection}
            loading={loading}
            enabledModelsView={enabledModels.view}
            onSelect={setSelection}
            onAddProvider={() => setPickerOpen(true)}
          />

          {/* Detail */}
          <ConfigDetail>
            <ConfigDetailStack className="is-fill">
              {loading ? null : detailContent ?? (
                <ConfigEmptyState>{t("i18n.selectProviderModel")}</ConfigEmptyState>
              )}
            </ConfigDetailStack>
          </ConfigDetail>
        </ConfigSplitView>
      </div>

        {/* Footer */}
        {showFooter && (
          <ConfigFooter status={(loadError || saveError) && (
            <span style={{ color: "#f87171" }}>
              {loadError ? t("models.configUnreadable", { error: loadError }) : saveError}
            </span>
          )}>
            {!embedded && <ConfigButton onClick={onClose}>{t("i18n.cancel")}</ConfigButton>}
            {showSaveButton && (
              <ConfigButton
                variant="primary"
                onClick={handleSave}
                disabled={saving || savedOk || loadError !== null}
                className={savedOk ? "is-success" : undefined}
              >
                {savedOk && (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
                    className="config-button-success-icon">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
                 <span>{savedOk ? t("i18n.saved") : saving ? t("i18n.saving") : t("i18n.save")}</span>
              </ConfigButton>
            )}
          </ConfigFooter>
        )}
    </ConfigPanelShell>
    {pickerOpen && (
      <AddProviderPicker
        oauthProviders={oauthProviders}
        apiKeyProviders={apiKeyProviders}
        onSelectOAuth={(id) => setSelection({ type: "oauth", providerId: id })}
        onSelectApiKey={(id) => setSelection({ type: "apikey", providerId: id })}
        onAddCustom={addCustomProvider}
        onClose={() => setPickerOpen(false)}
      />
    )}
    </>
  );
}
