"use client";

import { useState, useEffect, useCallback, useDeferredValue, useMemo, useRef, type ButtonHTMLAttributes, type DragEvent } from "react";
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
  extendModelSelection,
  modelDropIndex,
  modifierClickSelection,
  moveModelEntry,
  removeModelEntries,
  savedModelIds,
  sortModelEntries,
  toggleModelSelection,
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
  EnabledModelsSection,
  useEnabledModels,
} from "./EnabledModelsSection";
import { providerBadgeLabel } from "./enabled-models-helpers";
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
  /** Sidebar row keys by model object: a moved row stays mounted, and keeps focus. */
  const modelKeysRef = useRef(new WeakMap<ModelEntry, string>());
  const modelKeySequenceRef = useRef(0);
  /** The model row being dragged, and the row its drop line is on. */
  const draggedModelRef = useRef<{ providerName: string; index: number } | null>(null);
  const [modelDrop, setModelDrop] = useState<{ providerName: string; index: number; after: boolean } | null>(null);
  const [modelSelection, setModelSelection] = useState<{ providerName: string; indices: Set<number> } | null>(null);
  const selectionAnchorRef = useRef<number | null>(null);
  const selectAllModelsRef = useRef<HTMLButtonElement | null>(null);
  const selectingProviderRef = useRef<string | null>(null);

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
        models.push({ id: discoveredModel.id, name: discoveredModel.name });
      }
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, []);

  const updateModel = useCallback((providerName: string, index: number, m: ModelEntry) => {
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      // The edited model keeps its row key, so its sidebar row is not remounted on every keystroke.
      const key = modelKeysRef.current.get(models[index]);
      if (key) modelKeysRef.current.set(m, key);
      models[index] = m;
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, []);

  useEffect(() => {
    if (!modelSelection) return;
    if (selection?.type === "provider" && selection.name === modelSelection.providerName) return;
    setModelSelection(null);
    selectionAnchorRef.current = null;
    draggedModelRef.current = null;
    setModelDrop(null);
  }, [modelSelection, selection]);

  useEffect(() => {
    const providerName = modelSelection?.providerName ?? null;
    if (providerName && providerName !== selectingProviderRef.current) {
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) {
        selectAllModelsRef.current?.focus({ preventScroll: true });
      }
    }
    selectingProviderRef.current = providerName;
  }, [modelSelection]);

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

  /**
   * Native drag and drop of a model row within its provider, as the right
   * panel's tabs do: desktop only, with edge scrolling.
   */
  const modelDragProps = (providerName: string, index: number, modelId: string): ButtonHTMLAttributes<HTMLButtonElement> => {
    if (modelSelection) return {};
    const target = (event: DragEvent<HTMLButtonElement>) => {
      const dragged = draggedModelRef.current;
      if (dragged?.providerName !== providerName) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      const after = event.clientY >= rect.top + rect.height / 2;
      return { from: dragged.index, to: modelDropIndex(dragged.index, index, after), after };
    };
    const endDrag = () => {
      draggedModelRef.current = null;
      setModelDrop(null);
    };
    return {
      draggable: !saving && !loadError,
      onDragStart: (event) => {
        draggedModelRef.current = { providerName, index };
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", modelId);
      },
      onDragOver: (event) => {
        const drop = target(event);
        if (!drop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const next = drop.to === drop.from ? null : { providerName, index, after: drop.after };
        setModelDrop((prev) => prev?.providerName === next?.providerName && prev?.index === next?.index && prev?.after === next?.after ? prev : next);
      },
      onDragLeave: (event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setModelDrop((prev) => prev?.providerName === providerName && prev.index === index ? null : prev);
      },
      onDrop: (event) => {
        const drop = target(event);
        if (!drop) return;
        event.preventDefault();
        moveModel(providerName, drop.from, drop.to);
        endDrag();
      },
      onDragEnd: endDrag,
    };
  };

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

  const startModelSelection = useCallback((providerName: string, indices: Iterable<number> = [], anchor: number | null = null) => {
    setSelection({ type: "provider", name: providerName });
    setModelSelection({ providerName, indices: new Set(indices) });
    selectionAnchorRef.current = anchor;
    draggedModelRef.current = null;
    setModelDrop(null);
  }, []);

  const exitModelSelection = useCallback(() => {
    setModelSelection(null);
    selectionAnchorRef.current = null;
    draggedModelRef.current = null;
    setModelDrop(null);
  }, []);

  const toggleSelectedModel = (providerName: string, index: number, shiftKey: boolean) => {
    if (!modelSelection || modelSelection.providerName !== providerName) return;
    const anchor = selectionAnchorRef.current;
    if (shiftKey && anchor !== null) {
      setModelSelection({ providerName, indices: extendModelSelection(modelSelection.indices, anchor, index) });
      return;
    }
    selectionAnchorRef.current = index;
    setModelSelection({ providerName, indices: toggleModelSelection(modelSelection.indices, index) });
  };

  const selectAllModels = (providerName: string) => {
    const count = config.providers?.[providerName]?.models?.length ?? 0;
    setModelSelection({ providerName, indices: new Set(Array.from({ length: count }, (_, index) => index)) });
    selectionAnchorRef.current = null;
  };

  const clearModelSelection = () => {
    setModelSelection((current) => current ? { ...current, indices: new Set() } : current);
    selectionAnchorRef.current = null;
  };

  const deleteSelectedModels = useCallback((providerName: string) => {
    if (saving || loadError || !modelSelection || modelSelection.providerName !== providerName) return;
    const next = removeModelEntries(config, savedModelIdsRef.current, providerName, [...modelSelection.indices]);
    if (!next) return;
    setConfig(next);
    setModelSelection({ providerName, indices: new Set() });
    selectionAnchorRef.current = null;
    setSavedOk(false);
    setSaveError(null);
    selectAllModelsRef.current?.focus({ preventScroll: true });
  }, [config, loadError, modelSelection, saving]);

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
      />
    );
  })();

  return (
    <>
    <ConfigPanelShell embedded={embedded} title={t("common.models")} subtitle="~/.pi/agent/models.json" closeLabel={t("i18n.close")} onClose={onClose}>
      <div
        className="models-config-layout"
        onKeyDown={(event) => {
          if (!modelSelection || event.key !== "Escape" || event.defaultPrevented) return;
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          exitModelSelection();
        }}
      >
        <EnabledModelsBanner controller={enabledModels} />

        {/* Body */}
        <ConfigSplitView>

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
                const isProviderSelected = selection?.type === "provider" && selection.name === pName;
                const models = pData.models ?? [];
                const selecting = modelSelection?.providerName === pName;
                const selectedCount = selecting ? modelSelection.indices.size : 0;
                return (
                  <div key={pName} style={{ marginBottom: 2 }}>
                    {/* Provider row */}
                    <ConfigSidebarItem
                      onClick={() => setSelection({ type: "provider", name: pName })}
                      active={isProviderSelected}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)", flexShrink: 0 }}>
                        <rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" />
                        <line x1="9" y1="1" x2="9" y2="4" /><line x1="15" y1="1" x2="15" y2="4" />
                        <line x1="9" y1="20" x2="9" y2="23" /><line x1="15" y1="20" x2="15" y2="23" />
                        <line x1="20" y1="9" x2="23" y2="9" /><line x1="20" y1="14" x2="23" y2="14" />
                        <line x1="1" y1="9" x2="4" y2="9" /><line x1="1" y1="14" x2="4" y2="14" />
                      </svg>
                      <ConfigSidebarText className="is-grow">
                        {pName}
                      </ConfigSidebarText>
                      {scopeBadge(pName)}
                    </ConfigSidebarItem>

                    {/* Model rows */}
                    {models.map((m, i) => {
                      const isModelSelected = selection?.type === "model" && selection.providerName === pName && selection.index === i;
                      const isChecked = selecting && modelSelection.indices.has(i);
                      let modelKey = modelKeysRef.current.get(m);
                      if (!modelKey) {
                        modelKey = `model-${++modelKeySequenceRef.current}`;
                        modelKeysRef.current.set(m, modelKey);
                      }
                      const drop = modelDrop?.providerName === pName && modelDrop.index === i ? modelDrop : null;
                      return (
                        <ConfigSidebarItem
                          key={modelKey}
                          active={!selecting && isModelSelected}
                          aria-pressed={selecting ? isChecked : undefined}
                          className={`models-sidebar-indented-item${isChecked ? " is-model-selected" : ""}`}
                          style={drop ? { boxShadow: `inset 0 ${drop.after ? "-2px" : "2px"} 0 var(--accent)` } : undefined}
                          aria-keyshortcuts={selecting ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
                          onClick={(event) => {
                            if (selecting) {
                              event.preventDefault();
                              toggleSelectedModel(pName, i, event.shiftKey);
                              return;
                            }
                            const openModel = selection?.type === "model" && selection.providerName === pName ? selection.index : null;
                            if (openModel !== null && (event.shiftKey || event.ctrlKey || event.metaKey)) {
                              event.preventDefault();
                              startModelSelection(pName, modifierClickSelection(openModel, i, event.shiftKey), i);
                              return;
                            }
                            setSelection({ type: "model", providerName: pName, index: i });
                          }}
                          onKeyDown={(event) => {
                            if (modelSelection || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                            const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
                            if (direction === null) return;
                            event.preventDefault();
                            moveModel(pName, i, i + direction);
                          }}
                          {...modelDragProps(pName, i, m.id)}
                        >
                          <ConfigSidebarText className="is-grow" style={{ color: m.id ? "var(--text-muted)" : "var(--text-dim)" }}>
                             {m.id || t("i18n.newModel")}
                          </ConfigSidebarText>
                          {isChecked && (
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: "var(--accent)", flexShrink: 0 }}>
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          )}
                          {m.reasoning && (
                            <span style={{ fontSize: 9, padding: "1px 4px", background: "rgba(99,102,241,0.12)", color: "rgba(99,102,241,0.8)", borderRadius: 3, flexShrink: 0 }}>T</span>
                          )}
                        </ConfigSidebarItem>
                      );
                    })}

                    {selecting ? (
                      <div key="selecting" className="models-sidebar-model-footer models-sidebar-selection-footer">
                        <button
                          type="button"
                          ref={selectAllModelsRef}
                          className="models-sidebar-selection-action is-grow"
                          onClick={() => selectAllModels(pName)}
                        >
                          {t("models.selectAll")}
                        </button>
                        <button
                          type="button"
                          className="models-sidebar-selection-action"
                          onClick={clearModelSelection}
                        >
                          {t("models.clearSelection")}
                        </button>
                        <button
                          type="button"
                          className="models-sidebar-selection-action is-danger"
                          disabled={saving || loadError !== null || selectedCount === 0}
                          onClick={() => deleteSelectedModels(pName)}
                        >
                          {t("models.deleteSelected", { count: selectedCount })}
                        </button>
                        <button
                          type="button"
                          className="models-sidebar-selection-action"
                          onClick={exitModelSelection}
                        >
                          {t("models.done")}
                        </button>
                      </div>
                    ) : (
                      <div key="footer" className="models-sidebar-model-footer">
                        <ConfigSidebarItem
                          className="models-sidebar-indented-item models-sidebar-add-item"
                          onClick={(e) => { e.stopPropagation(); addModel(pName); }}
                        >
                           <ConfigSidebarText>+ {t("i18n.model")}</ConfigSidebarText>
                        </ConfigSidebarItem>
                        <button
                          type="button"
                          className="models-sidebar-sort-button"
                          aria-label={t("models.sortByName")}
                          title={t("models.sortByName")}
                          disabled={saving || loadError !== null || models.length < 2}
                          onClick={() => sortModels(pName)}
                        >
                          A–Z
                        </button>
                        <button
                          type="button"
                          className="models-sidebar-select-button"
                          disabled={saving || loadError !== null || models.length === 0}
                          onClick={() => startModelSelection(pName)}
                        >
                          {t("models.select")}
                        </button>
                      </div>
                    )}
                  </div>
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
