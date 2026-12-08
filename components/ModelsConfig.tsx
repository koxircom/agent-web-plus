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
} from "@/lib/settings-tab-prefetch";
import {
  collectModelRenames,
  discoveredModelToEntry,
  moveModelEntry,
  removeModelEntries,
  savedModelIds,
  sortModelEntries,
  trackAddedModels,
  type ModelOrderChange,
} from "./models-config-helpers";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigFooter,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSidebar,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
} from "./SettingsUi";
import {
  EnabledModelsBanner,
  useEnabledModels,
} from "./EnabledModelsSection";
import { providerBadgeLabel } from "./enabled-models-helpers";
import { resolveProviderGroupBrand } from "@/lib/model-brand";
import { ModelLogo } from "./ModelLogo";
import { ProviderIcon } from "./ProviderIcon";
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

// ── Main component ────────────────────────────────────────────────────────────

export function ModelsConfig({ onClose, embedded = false, cwd = null }: {
  onClose: () => void; embedded?: boolean; cwd?: string | null;
}) {
  const { t } = useI18n();
  // `enabledModels` lives in pi's settings, not models.json, so these switches
  // apply immediately instead of waiting for this panel's Save button.
  const enabledModels = useEnabledModels(cwd);
  const [config, setConfig] = useState<ModelsJson>({ providers: {} });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Set when models.json could not be read. Saving stays disabled: the draft
  // would not contain the file's providers, and a save replaces the whole file.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(readRememberedSelection);
  const [oauthProviders, setOauthProviders] = useState<OAuthProvider[]>([]);
  const [apiKeyProviders, setApiKeyProviders] = useState<ApiKeyProvider[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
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

  const refreshAuthProviders = useCallback(() => {
    loadAuthProviders(false);
  }, [loadAuthProviders]);

  useEffect(() => {
    fetchCachedSettingsJson<ModelsJson>("/api/models-config")
      .then((d) => {
        const normalized = d.providers ? d : { ...d, providers: {} };
        setConfig(normalized);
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
    setConfig((prev) => {
      const providers = { ...(prev.providers ?? {}) };
      delete providers[name];
      return { ...prev, providers };
    });
    setConfig((prev) => {
      const remaining = Object.keys(prev.providers ?? {});
      setSelection(remaining.length > 0 ? { type: "provider", name: remaining[0] } : null);
      return prev;
    });
  }, []);

  const addModel = useCallback((providerName: string) => {
    trackAddedModels(savedModelIdsRef.current, providerName, 1);
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? []), { id: "" }];
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
    setConfig((prev) => {
      const idx = (prev.providers?.[providerName]?.models?.length ?? 1) - 1;
      setSelection({ type: "model", providerName, index: idx });
      return prev;
    });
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

  const updateModel = useCallback((providerName: string, index: number, m: ModelEntry) => {
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      models[index] = m;
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, []);

  const applyModelOrder = useCallback((change: ModelOrderChange<ModelsJson> | null) => {
    if (!change) return;
    setConfig(change.config);
    setSavedOk(false);
    setSaveError(null);
    setSelection((current) => current?.type === "model" && current.providerName === change.providerName
      ? { ...current, index: change.order.indexOf(current.index) }
      : current);
  }, []);

  const moveModel = useCallback((providerName: string, from: number, to: number) => {
    if (saving || loadError) return;
    applyModelOrder(moveModelEntry(config, savedModelIdsRef.current, providerName, from, to));
  }, [applyModelOrder, config, loadError, saving]);

  const sortModels = useCallback((providerName: string) => {
    if (saving || loadError) return;
    applyModelOrder(sortModelEntries(config, savedModelIdsRef.current, providerName));
  }, [applyModelOrder, config, loadError, saving]);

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
    const next = removeModelEntries(config, savedModelIdsRef.current, providerName, indices);
    if (!next) return;
    setConfig(next);
    setSavedOk(false);
    setSaveError(null);
  }, [config, loadError, saving]);

  const handleSave = useCallback(async () => {
    if (loadError) return;
    setSaving(true);
    setSaveError(null);
    setSavedOk(false);
    try {
      invalidateSettingsPrefetch("/api/models-config");
      const res = await fetch("/api/models-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) setSaveError(d.error ?? `HTTP ${res.status}`);
      else {
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 2000);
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
      setSaveError(String(e));
    } finally {
      invalidateSettingsPrefetch("/api/models-config");
      invalidateSettingsPrefetch("/api/auth/providers");
      invalidateSettingsPrefetch("/api/models/enabled");
      setSaving(false);
    }
  }, [config, enabledModels, loadError]);

  const providers = useMemo(() => Object.entries(config.providers ?? {}), [config.providers]);
  const deferredProviders = useDeferredValue(providers);
  // `12/40` next to a provider makes a narrowed selector visible at a glance.
  const scopeBadge = (providerId: string) => {
    const label = providerBadgeLabel(enabledModels.view, providerId);
    return label ? <span className="models-sidebar-badge">{label}</span> : null;
  };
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

  return (
    <>
    <ConfigPanelShell embedded={embedded} title={t("common.models")} subtitle="~/.pi/agent/models.json" closeLabel={t("i18n.close")} onClose={onClose}>
      <div className="models-config-layout has-provider-dropdown">
        <EnabledModelsBanner controller={enabledModels} />

        {/* Body */}
        <ConfigSplitView>
          <ModelsProviderDropdown
            activeOAuth={activeOAuth}
            activeApiKey={activeApiKey}
            customProviders={deferredProviders}
            selection={selection}
            loading={loading}
            enabledModelsView={enabledModels.view}
            onSelect={setSelection}
            onAddProvider={() => setPickerOpen(true)}
          />

          {/* Left: tree */}
          <ConfigSidebar>
            <ConfigSidebarList>
              {/* Active OAuth subscriptions */}
              {activeOAuth.map((p) => {
                const isSelected = selection?.type === "oauth" && selection.providerId === p.id;
                return (
                  <ConfigSidebarItem
                    key={p.id}
                    active={isSelected}
                    onClick={() => setSelection({ type: "oauth", providerId: p.id })}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <ConfigSidebarText className="is-grow">{p.name}</ConfigSidebarText>
                    {scopeBadge(p.id)}
                  </ConfigSidebarItem>
                );
              })}

              {/* Active API key providers */}
              {activeApiKey.map((p) => {
                const isSelected = selection?.type === "apikey" && selection.providerId === p.id;
                return (
                  <ConfigSidebarItem
                    key={p.id}
                    active={isSelected}
                    onClick={() => setSelection({ type: "apikey", providerId: p.id })}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <ConfigSidebarText className="is-grow">{p.displayName}</ConfigSidebarText>
                    {scopeBadge(p.id)}
                  </ConfigSidebarItem>
                );
              })}

              {/* Divider before custom providers, only when there are active managed providers */}
              {(activeOAuth.length > 0 || activeApiKey.length > 0) && providers.length > 0 && (
                <div style={{ margin: "4px 8px", borderTop: "1px solid var(--border)" }} />
              )}

              {/* Custom providers */}
              {loading ? (
                 <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-muted)" }}>{t("i18n.loading")}</div>
              ) : deferredProviders.map(([pName, pData]) => {
                const isProviderSelected = (selection?.type === "provider" && selection.name === pName)
                  || (selection?.type === "model" && selection.providerName === pName);
                const models = pData.models ?? [];
                const customProviderBrand = resolveProviderGroupBrand(
                  pName,
                  models.map((m) => ({ provider: pName, modelId: m.id, name: m.name })),
                );
                return (
                  <ConfigSidebarItem
                    key={pName}
                    onClick={() => setSelection({ type: "provider", name: pName })}
                    active={isProviderSelected}
                  >
                    <ModelLogo
                      brand={customProviderBrand}
                      provider={pName}
                      size={14}
                      style={{ color: "var(--text-dim)" }}
                    />
                    <ConfigSidebarText className="is-grow">
                      {pName}
                    </ConfigSidebarText>
                    {scopeBadge(pName)}
                  </ConfigSidebarItem>
                );
              })}
            </ConfigSidebarList>

            {/* Add provider */}
            <ConfigListAction onClick={() => setPickerOpen(true)}>{t("i18n.addProvider")}</ConfigListAction>
          </ConfigSidebar>

          {/* Right: detail */}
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
        <ConfigFooter status={(loadError || saveError) && (
          <span style={{ color: "#f87171" }}>
            {loadError ? t("models.configUnreadable", { error: loadError }) : saveError}
          </span>
        )}>
          {!embedded && <ConfigButton onClick={onClose}>{t("i18n.cancel")}</ConfigButton>}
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
        </ConfigFooter>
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
